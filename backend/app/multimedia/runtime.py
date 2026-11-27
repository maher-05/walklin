from __future__ import annotations

import logging
import os
import asyncio
import math
from datetime import datetime

from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.embedding_indexer import EmbeddingIndexer
from app.multimedia.mock_repository import MockMultimediaRepository
from app.multimedia.postgres_repository import (
    PostgresMultimediaRepository,
)

logger = logging.getLogger("walklin.multimedia")


class MultimediaRuntime:
    """Application-lifespan owner for the optional multimedia coordinator."""

    def __init__(self) -> None:
        self.coordinator: MultimediaCoordinator | None = None
        self.embedding_indexer: EmbeddingIndexer | None = None
        self._analysis_tasks: set[asyncio.Task[None]] = set()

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
            try:
                from processing.frame_novelty import is_novel_frame
            except ImportError:
                # Test doubles and legacy adapters may not expose Stage 9;
                # preserve real-mode startup while leaving novelty disabled.
                is_novel_frame = None
                logger.warning("Stage 9 novelty filter is unavailable; using quality-only persistence")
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
            novelty_evaluator=is_novel_frame if mode == "real" else None,
            novelty_threshold=self._positive_float("WALKLIN_MULTIMEDIA_NOVELTY_THRESHOLD", 0.06),
        )
        await self.coordinator.start()
        indexing_enabled = os.getenv("WALKLIN_MULTIMEDIA_EMBEDDINGS", "0").strip().lower() in {
            "1", "true", "yes", "on"
        }
        if indexing_enabled and mode == "real":
            self.embedding_indexer = EmbeddingIndexer(
                repository,
                max_pending=self._positive_int("WALKLIN_MULTIMEDIA_EMBEDDING_QUEUE", 8),
            )
            self.coordinator.set_frame_stored_callback(self.embedding_indexer.submit)
            logger.info("OpenCLIP multimedia indexing enabled (lazy process worker)")
        stream_manager.set_frame_subscriber(self.coordinator)

    async def session_created(self, session_id: str) -> None:
        if self.coordinator is not None:
            await self.coordinator.session_created(session_id)

    async def session_ended(self, session_id: str) -> None:
        if self.coordinator is not None:
            await self.coordinator.end_session(session_id)

    def schedule_ocr_persistence(
        self, session_id: str, captured_at: datetime, text: str
    ) -> bool:
        if not text.strip() or self.coordinator is None:
            return False
        repository = self.coordinator.repository
        if not hasattr(repository, "store_ocr") or len(self._analysis_tasks) >= 64:
            return False
        task = asyncio.create_task(
            self._persist_ocr(self.coordinator, repository, session_id, captured_at, text)
        )
        self._track_analysis_task(task)
        return True

    def schedule_object_persistence(
        self,
        session_id: str,
        captured_at: datetime,
        image_width: int,
        image_height: int,
        detections: list[dict],
    ) -> bool:
        if self.coordinator is None or not detections:
            return False
        repository = self.coordinator.repository
        if not hasattr(repository, "store_object") or len(self._analysis_tasks) >= 64:
            return False
        task = asyncio.create_task(
            self._persist_objects(
                self.coordinator,
                repository,
                session_id,
                captured_at,
                image_width,
                image_height,
                detections,
            )
        )
        self._track_analysis_task(task)
        return True

    def _track_analysis_task(self, task: asyncio.Task[None]) -> None:
        self._analysis_tasks.add(task)
        task.add_done_callback(self._analysis_tasks.discard)

    async def _persist_ocr(self, coordinator, repository, session_id, captured_at, text) -> None:
        try:
            source = await coordinator.wait_for_source_frame(
                session_id,
                captured_at,
                self._positive_float("WALKLIN_MULTIMEDIA_ASSOCIATION_TIMEOUT", 1.0),
            )
            if source is None:
                return
            if not coordinator.source_is_current(source):
                return
            await asyncio.to_thread(repository.store_ocr, source.frame_id, text, None, None)
        except Exception as exc:
            logger.warning("Optional OCR persistence failed (%s)", type(exc).__name__)

    async def _persist_objects(
        self, coordinator, repository, session_id, captured_at,
        image_width, image_height, detections,
    ) -> None:
        try:
            source = await coordinator.wait_for_source_frame(
                session_id,
                captured_at,
                self._positive_float("WALKLIN_MULTIMEDIA_ASSOCIATION_TIMEOUT", 1.0),
            )
            if source is None or source.width != image_width or source.height != image_height:
                return
            if not coordinator.source_is_current(source):
                return
            for item in detections:
                bbox = self._integer_bbox(item["bbox_xyxy"], image_width, image_height)
                if bbox is None:
                    continue
                await asyncio.to_thread(
                    repository.store_object,
                    source.frame_id,
                    str(item["label"]),
                    float(item["confidence"]),
                    bbox,
                )
        except Exception as exc:
            logger.warning("Optional object persistence failed (%s)", type(exc).__name__)

    @staticmethod
    def _integer_bbox(values, width: int, height: int) -> list[int] | None:
        if not isinstance(values, (list, tuple)) or len(values) != 4:
            return None
        try:
            numbers = [float(value) for value in values]
            if any(not math.isfinite(value) for value in numbers):
                return None
            x1, y1, x2, y2 = (
                math.floor(numbers[0]), math.floor(numbers[1]),
                math.ceil(numbers[2]), math.ceil(numbers[3]),
            )
            if not (0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height):
                return None
            return [x1, y1, x2, y2]
        except (TypeError, ValueError):
            return None

    async def shutdown(self, stream_manager) -> None:
        stream_manager.set_frame_subscriber(None)
        for task in self._analysis_tasks:
            task.cancel()
        if self._analysis_tasks:
            await asyncio.gather(*self._analysis_tasks, return_exceptions=True)
        self._analysis_tasks.clear()
        if self.coordinator is not None:
            await self.coordinator.shutdown()
        if self.embedding_indexer is not None:
            self.embedding_indexer.close()
        self.embedding_indexer = None
        self.coordinator = None

    @staticmethod
    def _positive_int(name: str, default: int) -> int:
        try:
            value = int(os.getenv(name, str(default)))
            return value if value > 0 else default
        except ValueError:
            return default

    @staticmethod
    def _positive_float(name: str, default: float) -> float:
        try:
            value = float(os.getenv(name, str(default)))
            return value if value > 0 else default
        except ValueError:
            return default


multimedia_runtime = MultimediaRuntime()
