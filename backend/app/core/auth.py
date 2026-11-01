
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

    def start(self) -> None:
        with self._lock:
            self._tokens.clear()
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
