
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI
from pydantic import BaseModel

from app.api.pairing import (
    router as pairing_router,
)
from app.api.sessions import (
    router as sessions_router,
)
from app.core.auth import pairing_service


@asynccontextmanager
async def lifespan(app: FastAPI):
    pairing_service.start()
    yield


app = FastAPI(
    title="Walklin API",
    description=(
        "Backend API for the Walklin "
        "visual assistant."
    ),
    version="0.1.0",
    lifespan=lifespan,
)


class HealthResponse(BaseModel):
    service: str
    status: str
    version: str


api_router = APIRouter(
    prefix="/api/v1"
)


@api_router.get(
    "/health",
    response_model=HealthResponse,
    tags=["System"],
)
def health_check() -> HealthResponse:

    return HealthResponse(
        service="walklin-backend",
        status="ok",
        version=app.version,
    )


api_router.include_router(pairing_router)
api_router.include_router(sessions_router)

app.include_router(api_router)
