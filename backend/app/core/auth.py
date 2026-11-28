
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
    history_id: str | None = None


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
        self._mobile_enroll_times: dict[str, list[datetime]] = {}

    def start(self) -> None:
        with self._lock:
            self._tokens.clear()
            self._mobile_enroll_times.clear()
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

    def enroll_mobile(self, device_name: str, peer_address: str, history_id: str | None = None) -> tuple[str, PairedClient]:
        """Grant a fresh, mobile-only token to one trusted-LAN client.

        This is not dashboard authentication. A client needs its own token
        to create a phone session, and the existing dashboard approval rules
        continue to restrict viewing anyone else's camera.
        """
        with self._lock:
            now = datetime.now(timezone.utc)
            self._mobile_enroll_times = {
                address: [at for at in attempts if now - at < timedelta(minutes=1)]
                for address, attempts in self._mobile_enroll_times.items()
                if any(now - at < timedelta(minutes=1) for at in attempts)
            }
            recent = self._mobile_enroll_times.setdefault(peer_address, [])
            if len(recent) >= 5 or sum(len(value) for value in self._mobile_enroll_times.values()) >= 30:
                raise HTTPException(
                    status_code=429,
                    detail="Too many mobile enrollment requests. Try again shortly.",
                )
            # Remove only expired credentials; active bearer tokens survive
            # subsequent enrollment requests until their normal expiry.
            self._tokens = {
                key: item for key, item in self._tokens.items()
                if item.expires_at > now
            }
            if len(self._tokens) >= 256:
                raise HTTPException(429, "Mobile enrollment capacity reached.")
            recent.append(now)
            token = secrets.token_urlsafe(32)
            client = PairedClient(
                device_id=f"dev_{uuid4().hex}",
                device_name=device_name,
                client_type="mobile",
                expires_at=now + timedelta(hours=8),
                history_id=history_id,
            )
            self._tokens[hashlib.sha256(token.encode()).hexdigest()] = client
            return token, client

    def mobile_client_for(self, device_id: str) -> PairedClient | None:
        """Find an authenticated, still-valid phone without disclosing its token."""
        with self._lock:
            now = datetime.now(timezone.utc)
            return next(
                (
                    client for client in self._tokens.values()
                    if client.client_type == "mobile"
                    and client.device_id == device_id
                    and now < client.expires_at
                ),
                None,
            )

    def list_active_mobile_clients(self) -> list[PairedClient]:
        """Trusted-LAN connection picker; exposes names and IDs, never tokens."""
        with self._lock:
            now = datetime.now(timezone.utc)
            return [
                client for client in self._tokens.values()
                if client.client_type == "mobile" and now < client.expires_at
            ][:32]

    def issue_approved_dashboard_token(
        self, dashboard: PairedClient
    ) -> tuple[str, PairedClient]:
        """Token for a dashboard already authorized by a mobile approval.

        Never expose this operation as an independent unauthenticated API.
        The access-request claim checks its high-entropy secret and existing
        approved link before calling this method.
        """
        if dashboard.client_type != "dashboard":
            raise HTTPException(403, "Only approved dashboards can claim credentials.")
        with self._lock:
            now = datetime.now(timezone.utc)
            self._tokens = {
                digest: item for digest, item in self._tokens.items()
                if now < item.expires_at
            }
            if len(self._tokens) >= 256:
                raise HTTPException(429, "Authentication token capacity reached.")
            token = secrets.token_urlsafe(32)
            issued = PairedClient(
                device_id=dashboard.device_id,
                device_name=dashboard.device_name,
                client_type="dashboard",
                expires_at=now + timedelta(hours=8),
            )
            self._tokens[hashlib.sha256(token.encode()).hexdigest()] = issued
            return token, issued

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
