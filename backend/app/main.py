
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.api.pairing import router as pairing_router
from app.api.sessions import router as sessions_router
from app.api.webrtc import router as webrtc_router
from app.api.vision import router as vision_router

from app.core.auth import pairing_service
from app.streaming.manager import stream_manager


@asynccontextmanager
async def lifespan(app: FastAPI):
    pairing_service.start()

    try:
        yield
    finally:
        await stream_manager.shutdown()


app = FastAPI(
    title="Walklin API",
    description=(
        "Backend API for the Walklin "
        "AI-powered visual assistant."
    ),
    version="0.1.0",
    lifespan=lifespan,
)


class HealthResponse(BaseModel):
    service: str
    status: str
    version: str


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


api_router.include_router(pairing_router)
api_router.include_router(sessions_router)
api_router.include_router(webrtc_router)
api_router.include_router(vision_router)

app.include_router(api_router)


@app.get(
    "/dev/webrtc-test",
    include_in_schema=False,
)
def webrtc_test_page():
    html_file = (
        Path(__file__).parent
        / "static"
        / "webrtc_test.html"
    )

    return FileResponse(html_file)
