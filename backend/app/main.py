
from fastapi import APIRouter, FastAPI
from pydantic import BaseModel


# Define the structure of our health-check response.
class HealthResponse(BaseModel):
    service: str
    status: str
    version: str


# Create the main FastAPI application.
app = FastAPI(
    title="Walklin API",
    description="Backend API for the Walklin visual assistant.",
    version="0.1.0",
)


# Group all version 1 API endpoints under /api/v1.
api_router = APIRouter(prefix="/api/v1")


@api_router.get(
    "/health",
    response_model=HealthResponse,
    tags=["System"],
)
def health_check() -> HealthResponse:
    """
    Verify that the Walklin backend is running.
    """
    return HealthResponse(
        service="walklin-backend",
        status="ok",
        version=app.version,
    )


# Register the API routes with the application.
app.include_router(api_router)
