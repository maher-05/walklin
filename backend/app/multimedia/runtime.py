from __future__ import annotations

import logging
import os

from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.mock_repository import MockMultimediaRepository
from app.multimedia.postgres_repository import (
    PostgresMultimediaRepository,
)

logger = logging.getLogger("walklin.multimedia")


class MultimediaRuntime:
    """Application-lifespan owner for the optional multimedia coordinator."""

    def __init__(self) -> None:
        self.coordinator: MultimediaCoordinator | None = None

    async def start(self, stream_manager) -> None:
        # Lifespan startup is normally once-only, but make accidental repeated
        # starts safe rather than leaking background workers.
        if self.coordinator is not None:
            await self.shutdown(stream_manager)
        mode = os.getenv("WALKLIN_MULTIMEDIA_MODE", "disabled").strip().lower()
        if mode == "mock":
            repository = MockMultimediaRepository(max_frames=128)
            logger.info("Mock multimedia integration enabled")
        elif mode == "real":
            try:
                repository = PostgresMultimediaRepository()
            except Exception:
                # A missing optional OpenCV/PostgreSQL dependency must never make
                # the WebRTC application unavailable.  Storage failures after a
                # successful startup are handled by the background worker too.
                logger.exception("Real multimedia mode is unavailable; integration disabled")
                stream_manager.set_frame_subscriber(None)
                return
            logger.info("Real PostgreSQL multimedia integration enabled")
        else:
            if mode != "disabled":
                logger.warning("Unknown multimedia mode; integration remains disabled")
            stream_manager.set_frame_subscriber(None)
            return
        queue_capacity = self._positive_int("WALKLIN_MULTIMEDIA_QUEUE_CAPACITY", 16)
        workers = self._positive_int("WALKLIN_MULTIMEDIA_WORKERS", 1)
        self.coordinator = MultimediaCoordinator(
            repository,
            queue_capacity=queue_capacity,
            worker_count=workers,
        )
        await self.coordinator.start()
        stream_manager.set_frame_subscriber(self.coordinator)

    async def session_created(self, session_id: str) -> None:
        if self.coordinator is not None:
            await self.coordinator.session_created(session_id)

    async def session_ended(self, session_id: str) -> None:
        if self.coordinator is not None:
            await self.coordinator.end_session(session_id)

    async def shutdown(self, stream_manager) -> None:
        stream_manager.set_frame_subscriber(None)
        if self.coordinator is not None:
            await self.coordinator.shutdown()
        self.coordinator = None

    @staticmethod
    def _positive_int(name: str, default: int) -> int:
        try:
            value = int(os.getenv(name, str(default)))
            return value if value > 0 else default
        except ValueError:
            return default


multimedia_runtime = MultimediaRuntime()
