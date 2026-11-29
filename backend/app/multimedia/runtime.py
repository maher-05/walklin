from __future__ import annotations

import logging
import os
import asyncio
import math
import threading
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.contracts import SourceFrameReference, StoredFrame
from app.multimedia.embedding_indexer import EmbeddingIndexer
from app.multimedia.mock_repository import MockMultimediaRepository
from app.multimedia.postgres_repository import (
    PostgresMultimediaRepository,
)
from app.memory.store import MemoryStoreUnavailable, memory_store

logger = logging.getLogger("walklin.multimedia")


@dataclass
class AutomaticAnalysisStats:
    queued: int = 0
    analyzed: int = 0
    ocr_successes: int = 0
    ocr_failures: int = 0
    yolo_successes: int = 0
    yolo_failures: int = 0
    busy: int = 0
    timeouts: int = 0
    dropped: int = 0
    skipped_closed: int = 0
    duplicate_notifications: int = 0
    results_persisted: int = 0
    last_latency_ms: float = 0.0
    last_ocr_latency_ms: float = 0.0
    last_yolo_latency_ms: float = 0.0


class AutomaticAnalysis:
    """Bounded, opt-in OCR/YOLO processing for already stored frames.

    The callback only performs ``put_nowait``.  Workers retrieve the exact
    stored frame by its frame ID and re-check the coordinator generation before
    every durable write.  This keeps storage and inference off the WebRTC loop.
    """

    def __init__(
        self,
        coordinator: MultimediaCoordinator,
        *,
        queue_capacity: int = 4,
        worker_count: int = 1,
        cooldown_seconds: float = 1.0,
        timeout_seconds: float = 20.0,
    ) -> None:
        if queue_capacity < 1 or worker_count < 1 or cooldown_seconds < 0 or timeout_seconds <= 0:
            raise ValueError("Automatic analysis bounds are invalid")
        self.coordinator = coordinator
        self.repository = coordinator.repository
        self.queue: asyncio.Queue[StoredFrame] = asyncio.Queue(queue_capacity)
        self.worker_count = worker_count
        self.cooldown_seconds = cooldown_seconds
        self.timeout_seconds = timeout_seconds
        self.stats = AutomaticAnalysisStats()
        self._workers: list[asyncio.Task[None]] = []
        self._closed = False
        self._seen: OrderedDict[str, None] = OrderedDict()
        self._capacity = max(queue_capacity * 4, 16)
        self._last_submitted: OrderedDict[str, datetime] = OrderedDict()

    async def start(self) -> None:
        if self._workers:
            return
        self._closed = False
        self._workers = [
            asyncio.create_task(self._worker(i), name=f"auto-analysis-{i}")
            for i in range(self.worker_count)
        ]

    def submit(self, stored: StoredFrame) -> bool:
        """Queue a notification without doing inference or blocking."""
        if self._closed:
            self.stats.skipped_closed += 1
            return False
        key = f"{stored.session_id}:{stored.captured_at.isoformat()}:{stored.frame_id}"
        if key in self._seen:
            self.stats.duplicate_notifications += 1
            return False
        previous = self._last_submitted.get(stored.session_id)
        if (
            previous is not None
            and self.cooldown_seconds
            and (stored.captured_at - previous).total_seconds() < self.cooldown_seconds
        ):
            self.stats.dropped += 1
            return False
        try:
            self.queue.put_nowait(stored)
        except asyncio.QueueFull:
            self.stats.dropped += 1
            logger.warning("Automatic analysis queue full; dropping frame session=%s", stored.session_id)
            return False
        self._seen[key] = None
        self._seen.move_to_end(key)
        self._last_submitted[stored.session_id] = stored.captured_at
        self._last_submitted.move_to_end(stored.session_id)
        while len(self._last_submitted) > self._capacity:
            self._last_submitted.popitem(last=False)
        while len(self._seen) > self._capacity:
            self._seen.popitem(last=False)
        self.stats.queued += 1
        return True

    async def _worker(self, index: int) -> None:
        while True:
            stored = await self.queue.get()
            started = asyncio.get_running_loop().time()
            try:
                source = self.coordinator.get_source_frame(stored.session_id, stored.captured_at)
                if source is None or source.frame_id != stored.frame_id:
                    self.stats.skipped_closed += 1
                    continue
                retrieved = await asyncio.to_thread(self.repository.get_frame, source.frame_id)
                retrieved_meta = retrieved.stored
                if (
                    retrieved_meta.frame_id != stored.frame_id
                    or retrieved_meta.session_id != stored.session_id
                    or retrieved_meta.captured_at != stored.captured_at
                    or retrieved_meta.width != stored.width
                    or retrieved_meta.height != stored.height
                    or retrieved.image_bgr.shape[:2] != (stored.height, stored.width)
                ):
                    logger.warning("Automatic analysis frame identity mismatch session=%s", stored.session_id)
                    self.stats.dropped += 1
                    continue
                image = retrieved.image_bgr
                await self._run_ocr(source, image)
                if self.coordinator.source_is_current(source):
                    await self._run_yolo(source, image)
                else:
                    self.stats.skipped_closed += 1
                self.stats.analyzed += 1
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Automatic analysis worker %s failed", index)
            finally:
                self.stats.last_latency_ms = round((asyncio.get_running_loop().time() - started) * 1000, 2)
                self.queue.task_done()

    async def _run_ocr(self, source: SourceFrameReference, image: Any) -> None:
        from app.api.ocr import ocr_flight_gate
        from app.api.sessions import lookup_session

        try:
            if not self.coordinator.source_is_current(source):
                self.stats.skipped_closed += 1
                return
            try:
                language = lookup_session(source.session_id).language
            except Exception:
                language = "en"
            started = asyncio.get_running_loop().time()
            result = await ocr_flight_gate.run(
                image, language, self.timeout_seconds
            )
            self.stats.last_ocr_latency_ms = round((asyncio.get_running_loop().time() - started) * 1000, 2)
            text = result.get("text", "") if isinstance(result, dict) else ""
            if not isinstance(text, str):
                raise ValueError("OCR response text is invalid")
            if text.strip():
                if not self.coordinator.source_is_current(source):
                    self.stats.skipped_closed += 1
                    return
                persisted = await self.coordinator.run_metadata_write(
                    source,
                    lambda: self.repository.store_ocr(
                        source.frame_id, text, None, None
                    ),
                )
                if persisted is not None:
                    self.stats.results_persisted += 1
            self.stats.ocr_successes += 1
        except asyncio.TimeoutError:
            self.stats.timeouts += 1
            self.stats.ocr_failures += 1
        except Exception as exc:
            name = type(exc).__name__
            if name == "AIEngineBusy":
                self.stats.busy += 1
            self.stats.ocr_failures += 1
            logger.warning("Automatic OCR failed (%s)", name)

    async def _run_yolo(self, source: SourceFrameReference, image: Any) -> None:
        from app.api.objects import detection_flight_gate

        try:
            if not self.coordinator.source_is_current(source):
                self.stats.skipped_closed += 1
                return
            started = asyncio.get_running_loop().time()
            result = await detection_flight_gate.run(image, self.timeout_seconds)
            self.stats.last_yolo_latency_ms = round((asyncio.get_running_loop().time() - started) * 1000, 2)
            detections = result.get("detections", []) if isinstance(result, dict) else []
            if not isinstance(detections, list):
                raise ValueError("YOLO response detections are invalid")
            if isinstance(result, dict):
                result_width = result.get("image_width", source.width)
                result_height = result.get("image_height", source.height)
                if int(result_width) != source.width or int(result_height) != source.height:
                    raise ValueError("YOLO response dimensions do not match stored frame")
            if not self.coordinator.source_is_current(source):
                self.stats.skipped_closed += 1
                return
            for item in detections:
                if not isinstance(item, dict):
                    continue
                bbox = self._integer_bbox(item.get("bbox_xyxy"), source.width, source.height)
                label = item.get("label")
                confidence = item.get("confidence")
                if bbox is None or not isinstance(label, str) or not label.strip():
                    continue
                try:
                    confidence_value = float(confidence)
                except (TypeError, ValueError):
                    continue
                if not 0 <= confidence_value <= 1:
                    continue
                if not self.coordinator.source_is_current(source):
                    self.stats.skipped_closed += 1
                    return
                persisted = await self.coordinator.run_metadata_write(
                    source,
                    lambda: self.repository.store_object(
                        source.frame_id,
                        label,
                        confidence_value,
                        bbox,
                    ),
                )
                if persisted is not None:
                    self.stats.results_persisted += 1
            self.stats.yolo_successes += 1
        except asyncio.TimeoutError:
            self.stats.timeouts += 1
            self.stats.yolo_failures += 1
        except Exception as exc:
            name = type(exc).__name__
            if name == "AIEngineBusy":
                self.stats.busy += 1
            self.stats.yolo_failures += 1
            logger.warning("Automatic YOLO failed (%s)", name)

    @staticmethod
    def _integer_bbox(values: Any, width: int, height: int) -> list[int] | None:
        if not isinstance(values, (list, tuple)) or len(values) != 4:
            return None
        try:
            numbers = [float(value) for value in values]
            if any(not math.isfinite(value) for value in numbers):
                return None
            x1, y1, x2, y2 = (math.floor(numbers[0]), math.floor(numbers[1]), math.ceil(numbers[2]), math.ceil(numbers[3]))
            return [x1, y1, x2, y2] if 0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height else None
        except (TypeError, ValueError):
            return None

    async def shutdown(self) -> None:
        self._closed = True
        while not self.queue.empty():
            try:
                self.queue.get_nowait()
                self.queue.task_done()
                self.stats.dropped += 1
            except asyncio.QueueEmpty:
                break
        for task in self._workers:
            task.cancel()
        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()

    def diagnostics(self) -> dict[str, int | float]:
        values = dict(vars(self.stats))
        values["queue_size"] = self.queue.qsize()
        return values


class MultimediaRuntime:
    """Application-lifespan owner for the optional multimedia coordinator."""

    def __init__(self) -> None:
        self.coordinator: MultimediaCoordinator | None = None
        self.embedding_indexer: EmbeddingIndexer | None = None
        self._post_storage_callbacks: list = []
        self.automatic_analysis: AutomaticAnalysis | None = None
        self._analysis_tasks: set[asyncio.Task[None]] = set()
        self._indexing_state_lock = threading.RLock()
        self._session_memory_owners: OrderedDict[str, tuple[str | None, int]] = OrderedDict()
        self._session_generation_counter = 0
        self._enabled_memory_owners: set[str] = set()

    async def start(self, stream_manager) -> None:
        # Lifespan startup is normally once-only, but make accidental repeated
        # starts safe rather than leaking background workers.
        if self.coordinator is not None:
            await self.shutdown(stream_manager)
        mode = os.getenv("WALKLIN_MULTIMEDIA_MODE", "disabled").strip().lower()
        with self._indexing_state_lock:
            self._session_memory_owners.clear()
            self._session_generation_counter = 0
            self._enabled_memory_owners.clear()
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
        automatic_enabled = os.getenv("WALKLIN_AUTO_ANALYSIS_ENABLED", "0").strip().lower() in {
            "1", "true", "yes", "on"
        }
        if automatic_enabled:
            self.automatic_analysis = AutomaticAnalysis(
                self.coordinator,
                queue_capacity=self._positive_int("WALKLIN_AUTO_ANALYSIS_QUEUE_CAPACITY", 4),
                worker_count=min(
                    self._positive_int("WALKLIN_AUTO_ANALYSIS_WORKERS", 1),
                    self._positive_int("WALKLIN_AUTO_ANALYSIS_MAX_CONCURRENT", 1),
                ),
                cooldown_seconds=self._nonnegative_float("WALKLIN_AUTO_ANALYSIS_COOLDOWN_SECONDS", 1.0),
                timeout_seconds=self._positive_float("WALKLIN_AUTO_ANALYSIS_TIMEOUT_SECONDS", 20.0),
            )
            await self.automatic_analysis.start()
            logger.info("Automatic OCR/YOLO analysis enabled")
        indexing_requested = os.getenv("WALKLIN_MULTIMEDIA_EMBEDDINGS", "0").strip().lower() in {
            "1", "true", "yes", "on"
        }
        indexing_enabled = indexing_requested
        if mode == "real":
            try:
                enabled_owner_ids = await asyncio.to_thread(memory_store.enabled_owner_ids)
                with self._indexing_state_lock:
                    self._enabled_memory_owners = enabled_owner_ids
                indexing_enabled = indexing_requested or bool(enabled_owner_ids)
            except MemoryStoreUnavailable:
                logger.info("Persistent memory settings unavailable; OpenCLIP remains disabled")
        self._post_storage_callbacks = []
        if indexing_enabled and mode == "real":
            if await self.enable_embedding_indexing():
                logger.info("OpenCLIP multimedia indexing enabled (lazy process worker)")
            else:
                logger.warning("OpenCLIP indexing requested but its dedicated environment is unavailable")
        if self.automatic_analysis is not None:
            self._post_storage_callbacks.append(self.automatic_analysis.submit)
        if self._post_storage_callbacks:
            self.coordinator.set_frame_stored_callback(self._fanout_callbacks(self._post_storage_callbacks))
        stream_manager.set_frame_subscriber(self.coordinator)

    @staticmethod
    def _fanout_callbacks(callbacks):
        def notify(stored: StoredFrame) -> None:
            for callback in callbacks:
                try:
                    callback(stored)
                except Exception:
                    logger.exception("Optional frame post-processing hook failed")
        return notify

    async def session_created(self, session_id: str, memory_owner_id: str | None = None) -> None:
        with self._indexing_state_lock:
            self._session_generation_counter += 1
            self._session_memory_owners[session_id] = (
                memory_owner_id,
                self._session_generation_counter,
            )
            self._session_memory_owners.move_to_end(session_id)
            while len(self._session_memory_owners) > 1024:
                self._session_memory_owners.popitem(last=False)
        if self.coordinator is not None:
            await self.coordinator.session_created(session_id)

    async def session_ended(self, session_id: str) -> None:
        if self.coordinator is not None:
            await self.coordinator.end_session(session_id)

    def set_owner_indexing(self, owner_id: str, enabled: bool) -> None:
        """Update the in-memory eligibility gate without querying PostgreSQL per frame."""
        with self._indexing_state_lock:
            if enabled:
                self._enabled_memory_owners.add(owner_id)
            else:
                self._enabled_memory_owners.discard(owner_id)

    def frame_indexing_allowed(self, stored: StoredFrame) -> bool:
        """Return strict owner eligibility for one stored frame without I/O."""
        with self._indexing_state_lock:
            owner_entry = self._session_memory_owners.get(stored.session_id)
            if owner_entry is None:
                return False
            owner_id, generation = owner_entry
            return (
                owner_id is not None
                and owner_id in self._enabled_memory_owners
                and stored.generation == generation
            )

    async def enable_embedding_indexing(self) -> bool:
        """Enable indexing for future stored frames without a backend restart."""
        if self.embedding_indexer is not None:
            return True
        if self.coordinator is None or not hasattr(self.coordinator.repository, "store_embedding"):
            return False
        available = getattr(EmbeddingIndexer, "available", None)
        if available is not None and not available():
            return False
        self.embedding_indexer = EmbeddingIndexer(
            self.coordinator.repository,
            max_pending=self._positive_int("WALKLIN_MULTIMEDIA_EMBEDDING_QUEUE", 8),
            is_eligible=self.frame_indexing_allowed,
        )
        self._post_storage_callbacks.append(self.embedding_indexer.submit)
        self.coordinator.set_frame_stored_callback(self._fanout_callbacks(self._post_storage_callbacks))
        return True

    async def disable_embedding_indexing(self) -> None:
        indexer = self.embedding_indexer
        self.embedding_indexer = None
        if indexer is not None:
            aclose = getattr(indexer, "aclose", None)
            if aclose is not None:
                await aclose()
            else:
                await asyncio.to_thread(indexer.close)
        self._post_storage_callbacks = [
            callback for callback in self._post_storage_callbacks
            if getattr(callback, "__self__", None) is not indexer
        ]
        if self.coordinator is not None:
            self.coordinator.set_frame_stored_callback(
                self._fanout_callbacks(self._post_storage_callbacks)
                if self._post_storage_callbacks else None
            )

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
        if self.automatic_analysis is not None:
            await self.automatic_analysis.shutdown()
        self.automatic_analysis = None
        if self.coordinator is not None:
            await self.coordinator.shutdown()
        if self.embedding_indexer is not None:
            aclose = getattr(self.embedding_indexer, "aclose", None)
            if aclose is not None:
                await aclose()
            else:
                close = getattr(self.embedding_indexer, "close", None)
                if close is not None:
                    await asyncio.to_thread(close)
        self.embedding_indexer = None
        self._post_storage_callbacks = []
        with self._indexing_state_lock:
            self._session_memory_owners.clear()
            self._session_generation_counter = 0
            self._enabled_memory_owners.clear()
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

    @staticmethod
    def _nonnegative_float(name: str, default: float) -> float:
        try:
            value = float(os.getenv(name, str(default)))
            return value if value >= 0 else default
        except ValueError:
            return default


multimedia_runtime = MultimediaRuntime()
