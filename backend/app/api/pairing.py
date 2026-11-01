
from typing import Literal

from fastapi import APIRouter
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
