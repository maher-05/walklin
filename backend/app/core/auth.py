
import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from threading import Lock
from typing import Annotated
from uuid import uuid4

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer


@dataclass(frozen=True)
class PairedClient:
    device_id: str
    device_name: str
    client_type: str
    expires_at: datetime

@dataclass
class PendingMobilePairing:
    device_name: str
    proof_hash: bytes
    expires_at: datetime
    approved: bool = False


class PairingService:
    """Temporary in-memory pairing and bearer-token registry."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._code_hash = b""
        self._code_expires_at = datetime.min.replace(
            tzinfo=timezone.utc
        )
        self._failed_attempts = 0
        self._attempt_window_start = datetime.now(timezone.utc)
        self._tokens: dict[str, PairedClient] = {}
        self._pending_mobile: dict[str, PendingMobilePairing] = {}
        self._request_times: list[datetime] = []

    def start(self) -> None:
        with self._lock:
            self._tokens.clear()
            self._pending_mobile.clear()
            self._request_times.clear()
            self._failed_attempts = 0
            self._attempt_window_start = datetime.now(timezone.utc)
            self._new_code_locked()

    def _new_code_locked(self) -> None:
        code = f"{secrets.randbelow(1_000_000):06d}"

        self._code_hash = hashlib.sha256(
            code.encode()
        ).digest()

        self._code_expires_at = (
            datetime.now(timezone.utc)
            + timedelta(minutes=10)
        )

        print(
            f"\n[Walklin] Pairing code: {code} "
            "(valid for 10 minutes; single use)\n",
            flush=True,
        )

    def exchange(
        self,
        code: str,
        device_name: str,
        client_type: str,
    ) -> tuple[str, PairedClient]:
        with self._lock:
            now = datetime.now(timezone.utc)

            if now >= self._code_expires_at:
                raise HTTPException(
                    status_code=401,
                    detail=(
                        "Pairing code expired. Restart the "
                        "server to generate a new code."
                    ),
                )

            if (
                now - self._attempt_window_start
                >= timedelta(minutes=1)
            ):
                self._attempt_window_start = now
                self._failed_attempts = 0

            if self._failed_attempts >= 5:
                raise HTTPException(
                    status_code=429,
                    detail=(
                        "Too many failed attempts. "
                        "Try again in one minute."
                    ),
                )

            supplied_hash = hashlib.sha256(
                code.encode()
            ).digest()

            if not secrets.compare_digest(
                supplied_hash,
                self._code_hash,
            ):
                self._failed_attempts += 1

                raise HTTPException(
                    status_code=401,
                    detail="Invalid pairing code.",
                )

            token = secrets.token_urlsafe(32)

            client = PairedClient(
                device_id=f"dev_{uuid4().hex}",
                device_name=device_name,
                client_type=client_type,
                expires_at=now + timedelta(hours=8),
            )

            token_hash = hashlib.sha256(
                token.encode()
            ).hexdigest()

            self._tokens[token_hash] = client

            self._failed_attempts = 0
            self._new_code_locked()

            return token, client

    def _valid_operator_code_locked(self, code: str) -> None:
        """Check the existing short-lived operator code with shared brute-force limits."""
        now = datetime.now(timezone.utc)
        if now >= self._code_expires_at:
            raise HTTPException(401, "Operator code expired. Restart the backend to renew it.")
        if now - self._attempt_window_start >= timedelta(minutes=1):
            self._attempt_window_start = now
            self._failed_attempts = 0
        if self._failed_attempts >= 5:
            raise HTTPException(429, "Too many attempts. Try again in one minute.")
        if not secrets.compare_digest(hashlib.sha256(code.encode()).digest(), self._code_hash):
            self._failed_attempts += 1
            raise HTTPException(401, "Invalid operator approval code.")

    def _purge_pending_locked(self, now: datetime) -> None:
        self._pending_mobile = {
            key: item for key, item in self._pending_mobile.items()
            if now < item.expires_at
        }

    def request_mobile_pairing(self, device_name: str) -> tuple[str, str, datetime]:
        """Public phone handshake. Approval is local to the backend operator."""
        now = datetime.now(timezone.utc)
        with self._lock:
            self._purge_pending_locked(now)
            self._request_times = [
                moment for moment in self._request_times
                if now - moment < timedelta(minutes=1)
            ]
            if len(self._request_times) >= 6 or len(self._pending_mobile) >= 10:
                raise HTTPException(429, "Too many pairing requests. Try again shortly.")
            request_id = uuid4().hex
            poll_secret = secrets.token_urlsafe(32)
            expires_at = now + timedelta(minutes=5)
            self._pending_mobile[request_id] = PendingMobilePairing(
                device_name=device_name,
                proof_hash=hashlib.sha256(poll_secret.encode()).digest(),
                expires_at=expires_at,
            )
            self._request_times.append(now)
            print(f"[Walklin] Phone requests pairing: {request_id}", flush=True)
            return request_id, poll_secret, expires_at

    def list_mobile_pairing_requests(self, operator_code: str) -> list[dict]:
        with self._lock:
            self._valid_operator_code_locked(operator_code)
            self._purge_pending_locked(datetime.now(timezone.utc))
            return [
                {
                    "request_id": request_id,
                    "device_name": item.device_name,
                    "expires_at": item.expires_at,
                    "status": "approved" if item.approved else "pending",
                }
                for request_id, item in self._pending_mobile.items()
            ]

    def approve_mobile_pairing(self, request_id: str, operator_code: str) -> None:
        with self._lock:
            self._valid_operator_code_locked(operator_code)
            self._purge_pending_locked(datetime.now(timezone.utc))
            item = self._pending_mobile.get(request_id)
            if item is None:
                raise HTTPException(404, "Pairing request not found or expired.")
            if item.approved:
                raise HTTPException(409, "This pairing request is already approved.")
            item.approved = True
            self._failed_attempts = 0
            self._new_code_locked()

    def reject_mobile_pairing(self, request_id: str, operator_code: str) -> None:
        with self._lock:
            self._valid_operator_code_locked(operator_code)
            self._purge_pending_locked(datetime.now(timezone.utc))
            if self._pending_mobile.pop(request_id, None) is None:
                raise HTTPException(404, "Pairing request not found or expired.")
            self._failed_attempts = 0
            self._new_code_locked()

    def claim_mobile_pairing(
        self, request_id: str, poll_secret: str
    ) -> tuple[str, str | None, PairedClient | None]:
        with self._lock:
            self._purge_pending_locked(datetime.now(timezone.utc))
            item = self._pending_mobile.get(request_id)
            if item is None:
                raise HTTPException(404, "Pairing request not found or expired.")
            if not secrets.compare_digest(
                item.proof_hash, hashlib.sha256(poll_secret.encode()).digest()
            ):
                raise HTTPException(403, "Pairing request is not owned by this phone.")
            if not item.approved:
                return "pending", None, None
            self._pending_mobile.pop(request_id)
            token = secrets.token_urlsafe(32)
            client = PairedClient(
                device_id=f"dev_{uuid4().hex}",
                device_name=item.device_name,
                client_type="mobile",
                expires_at=datetime.now(timezone.utc) + timedelta(hours=8),
            )
            self._tokens[hashlib.sha256(token.encode()).hexdigest()] = client
            return "approved", token, client

    def authenticate(self, token: str) -> PairedClient:
        token_hash = hashlib.sha256(
            token.encode()
        ).hexdigest()

        with self._lock:
            client = self._tokens.get(token_hash)

            if (
                client is None
                or datetime.now(timezone.utc)
                >= client.expires_at
            ):
                self._tokens.pop(token_hash, None)

                raise HTTPException(
                    status_code=401,
                    detail="Invalid or expired access token.",
                    headers={
                        "WWW-Authenticate": "Bearer"
                    },
                )

            return client


pairing_service = PairingService()
bearer = HTTPBearer()


def get_current_client(
    credentials: Annotated[
        HTTPAuthorizationCredentials,
        Depends(bearer),
    ],
) -> PairedClient:
    return pairing_service.authenticate(
        credentials.credentials
    )
