
from fastapi import APIRouter, FastAPI
from pydantic import BaseModel

from app.api.sessions import router as sessions_router


class HealthResponse(BaseModel):
    service: str
    status: str
    version: str


app = FastAPI(
    title="Walklin API",
    description="Backend API for the Walklin visual assistant.",
    version="0.1.0",
)


api_router = APIRouter(prefix="/api/v1")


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


api_router.include_router(sessions_router)

app.include_router(api_router)
