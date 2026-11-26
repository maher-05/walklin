
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.core.auth import pairing_service


router = APIRouter(
    prefix="/pairing",
    tags=["Pairing"],
)


class PairingRequest(BaseModel):
    pairing_code: str = Field(
        pattern=r"^\d{6}$"
    )
    device_name: str = Field(
        min_length=1,
        max_length=80,
    )
    client_type: Literal[
        "mobile",
        "dashboard",
    ]


class PairingResponse(BaseModel):
    access_token: str
    token_type: str
    expires_in_seconds: int
    device_id: str


@router.post(
    "/exchange",
    response_model=PairingResponse,
)
def exchange_pairing_code(
    request: PairingRequest,
) -> PairingResponse:

    token, client = pairing_service.exchange(
        code=request.pairing_code,
        device_name=request.device_name,
        client_type=request.client_type,
    )

    return PairingResponse(
        access_token=token,
        token_type="bearer",
        expires_in_seconds=8 * 60 * 60,
        device_id=client.device_id,
    )


# The legacy /exchange endpoint remains available for dashboard and migration
# compatibility. The mobile's accessible onboarding does NOT require a code.
class MobilePairingCreate(BaseModel):
    device_name: str = Field(min_length=1, max_length=80)


class MobilePairingCreated(BaseModel):
    request_id: str
    poll_secret: str
    expires_at: datetime
    status: Literal["pending"] = "pending"


class MobilePairingClaim(BaseModel):
    poll_secret: str = Field(min_length=32, max_length=128)


class MobilePairingResult(BaseModel):
    status: Literal["pending", "approved"]
    credentials: PairingResponse | None = None


class OperatorApproval(BaseModel):
    operator_code: str = Field(pattern=r"^\d{6}$")


class OperatorRequestItem(BaseModel):
    request_id: str
    device_name: str
    expires_at: datetime
    status: Literal["pending", "approved"]


class OperatorRequests(BaseModel):
    requests: list[OperatorRequestItem]


def _only_backend_operator(connection: Request) -> None:
    # Local development demo only. Do not treat an arbitrary LAN dashboard,
    # an X-Forwarded-For header, or a phone as an operator.
    if connection.client is None or connection.client.host not in {"127.0.0.1", "::1"}:
        raise HTTPException(403, "Local backend operator approval is required.")


@router.post("/requests", response_model=MobilePairingCreated, status_code=201)
def request_accessible_mobile_pairing(body: MobilePairingCreate) -> MobilePairingCreated:
    request_id, poll_secret, expires_at = pairing_service.request_mobile_pairing(body.device_name)
    return MobilePairingCreated(
        request_id=request_id, poll_secret=poll_secret, expires_at=expires_at
    )


@router.post("/requests/{request_id}/claim", response_model=MobilePairingResult)
def claim_accessible_mobile_pairing(
    request_id: str, body: MobilePairingClaim
) -> MobilePairingResult:
    status, token, client = pairing_service.claim_mobile_pairing(request_id, body.poll_secret)
    credentials = (
        PairingResponse(
            access_token=token,
            token_type="bearer",
            expires_in_seconds=8 * 60 * 60,
            device_id=client.device_id,
        )
        if token is not None and client is not None else None
    )
    return MobilePairingResult(status=status, credentials=credentials)


@router.post("/admin/requests", response_model=OperatorRequests)
def list_local_mobile_pairing_requests(
    body: OperatorApproval, connection: Request
) -> OperatorRequests:
    _only_backend_operator(connection)
    return OperatorRequests(
        requests=[
            OperatorRequestItem(**row)
            for row in pairing_service.list_mobile_pairing_requests(body.operator_code)
        ]
    )


@router.post("/admin/requests/{request_id}/approve", status_code=204)
def approve_local_mobile_pairing_request(
    request_id: str, body: OperatorApproval, connection: Request
) -> None:
    _only_backend_operator(connection)
    pairing_service.approve_mobile_pairing(request_id, body.operator_code)


@router.post("/admin/requests/{request_id}/reject", status_code=204)
def reject_local_mobile_pairing_request(
    request_id: str, body: OperatorApproval, connection: Request
) -> None:
    _only_backend_operator(connection)
    pairing_service.reject_mobile_pairing(request_id, body.operator_code)
