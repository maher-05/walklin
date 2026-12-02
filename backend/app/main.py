
# Walklin's hybrid backend processes frames on CPU. Disable OpenCV's
# opportunistic OpenCL initialization BEFORE importing CV2 through other
# modules; this avoids driver-dependent Windows GPU context warnings.
import os
import logging
os.environ.setdefault("OPENCV_OPENCL_RUNTIME", "disabled")

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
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
from app.api.alerts import router as alerts_router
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

_MEMORY_DIAGNOSTIC_PATHS = frozenset({
    "/api/v1/pairing/mobile/auto-enroll",
    "/api/v1/memory/identity",
    "/api/v1/memory/settings",
    "/api/v1/memory/search",
    "/api/v1/memory/ask",
})
_MEMORY_DIAGNOSTIC_REASONS = {
    "Invalid or expired access token.": "invalid_bearer",
    "Invalid persistent memory credentials": "invalid_memory_identity",
    "Persistent memory credentials are required.": "memory_headers_missing",
    "Persistent memory credentials are required together": "memory_headers_missing",
    "Persistent memory storage is unavailable": "memory_storage_unavailable",
    "Only the owning mobile client can access phone memory": "mobile_client_required",
    "Only a mobile client can register phone memory": "mobile_client_required",
    "Image retrieval is disabled": "retrieval_disabled",
    "OpenCLIP indexing is unavailable": "openclip_unavailable",
    "Mobile auto-enrollment is disabled on this backend.": "auto_enrollment_disabled",
    "Mobile enrollment requires a trusted local network.": "trusted_lan_required",
    "Too many mobile enrollment requests. Try again shortly.": "enrollment_rate_limited",
}


def _memory_diagnostic_reason(status: int, detail: object) -> str:
    if isinstance(detail, dict) and isinstance(detail.get("code"), str):
        code = detail["code"]
        if code in _MEMORY_DIAGNOSTIC_REASONS.values():
            return code
    if isinstance(detail, str) and detail in _MEMORY_DIAGNOSTIC_REASONS:
        return _MEMORY_DIAGNOSTIC_REASONS[detail]
    if status == 422:
        return "request_validation_failed"
    if status == 429:
        return "rate_limited"
    if status == 401:
        return "unauthorized"
    if status == 403:
        return "forbidden"
    if status >= 500:
        return "server_error"
    return "http_error"


def _memory_diagnostic_logger() -> logging.Logger | None:
    destination = os.getenv("WALKLIN_MEMORY_DIAGNOSTICS_LOG", "").strip()
    if not destination:
        return None
    logger = logging.getLogger("walklin.memory_diagnostics")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    if not logger.handlers:
        try:
            path = Path(destination)
            path.parent.mkdir(parents=True, exist_ok=True)
            handler = logging.FileHandler(path, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
            logger.addHandler(handler)
        except OSError:
            logging.getLogger(__name__).warning("Could not initialize sanitized memory diagnostics log")
            return None
    return logger


@app.middleware("http")
async def log_sanitized_memory_responses(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path in _MEMORY_DIAGNOSTIC_PATHS:
        logger = _memory_diagnostic_logger()
        if logger is not None:
            reason = getattr(request.state, "walklin_memory_diagnostic_reason", "ok")
            logger.info("method=%s path=%s status=%d reason=%s", request.method, path, response.status_code, reason)
    return response


@app.exception_handler(HTTPException)
async def log_memory_http_exception(request: Request, exc: HTTPException):
    if request.url.path in _MEMORY_DIAGNOSTIC_PATHS:
        request.state.walklin_memory_diagnostic_reason = _memory_diagnostic_reason(exc.status_code, exc.detail)
    return await http_exception_handler(request, exc)


@app.exception_handler(RequestValidationError)
async def log_memory_validation_exception(request: Request, exc: RequestValidationError):
    if request.url.path in _MEMORY_DIAGNOSTIC_PATHS:
        request.state.walklin_memory_diagnostic_reason = "request_validation_failed"
    return await request_validation_exception_handler(request, exc)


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
api_router.include_router(alerts_router)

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
