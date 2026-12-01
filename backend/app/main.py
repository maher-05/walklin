
# Walklin's hybrid backend processes frames on CPU. Disable OpenCV's
# opportunistic OpenCL initialization BEFORE importing CV2 through other
# modules; this avoids driver-dependent Windows GPU context warnings.
import os
os.environ.setdefault("OPENCV_OPENCL_RUNTIME", "disabled")

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.api.pairing import (
    router as pairing_router,
)
from app.api.sessions import (
    router as sessions_router,
)
from app.api.dashboard_links import router as dashboard_links_router
from app.api.dashboard_access import router as dashboard_access_router
from app.api.dashboard_voice import router as dashboard_voice_router
from app.api.webrtc import (
    router as webrtc_router,
)
from app.api.ocr import router as ocr_router
from app.api.objects import router as objects_router
from app.api.questions import router as questions_router
from app.api.visual_questions import router as visual_questions_router
from app.api.transcribe import router as transcribe_router
from app.api.multimedia import router as multimedia_router
from app.api.ask import router as ask_router
from app.api.memory import router as memory_router
from app.api.conversation import router as conversation_router
from app.core.auth import pairing_service
from app.core.dashboard_links import dashboard_link_service
from app.core.dashboard_access import dashboard_access_service
from app.core.dashboard_voice import dashboard_voice_service
from app.multimedia.runtime import multimedia_runtime
from app.streaming.manager import stream_manager
from app.conversation.manager import conversation_manager


@asynccontextmanager
async def lifespan(app: FastAPI):
    pairing_service.start()
    # Links use the same local-development, process-memory lifecycle as tokens.
    dashboard_link_service.reset()
    dashboard_access_service.reset()
    dashboard_voice_service.reset()
    conversation_manager.reset()
    await multimedia_runtime.start(stream_manager)

    try:
        yield
    finally:
        await stream_manager.shutdown()
        await multimedia_runtime.shutdown(stream_manager)
        conversation_manager.reset()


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
api_router.include_router(dashboard_links_router)
api_router.include_router(dashboard_access_router)
api_router.include_router(dashboard_voice_router)
api_router.include_router(webrtc_router)
api_router.include_router(ocr_router)
api_router.include_router(objects_router)
api_router.include_router(questions_router)
api_router.include_router(visual_questions_router)
api_router.include_router(transcribe_router)
api_router.include_router(multimedia_router)
api_router.include_router(ask_router)
api_router.include_router(memory_router)
api_router.include_router(conversation_router)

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
