from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from dataclasses import asdict, dataclass, replace
from datetime import datetime
from typing import Callable, TypeVar

import numpy as np

from app.multimedia.contracts import (
    FrameAssociation,
    FrameAssociationStatus,
    FrameCandidate,
    InvalidFrameError,
    MultimediaRepository,
    RepositoryError,
    SourceFrameReference,
    StoredFrame,
    candidate_key_for,
)

logger = logging.getLogger("walklin.multimedia")
_WriteResult = TypeVar("_WriteResult")


@dataclass
class MultimediaStats:
    candidates_received: int = 0
    accepted: int = 0
    rejected: int = 0
    stored: int = 0
    failed: int = 0
    dropped: int = 0
    cancelled: int = 0
    duplicates: int = 0
    novelty_rejected: int = 0
    session_ended: int = 0


class MultimediaCoordinator:
    """Non-blocking sampled-frame consumer with bounded, mockable processing."""

    def __init__(
        self,
        repository: MultimediaRepository,
        *,
        queue_capacity: int = 16,
        worker_count: int = 1,
        dedupe_capacity: int = 1024,
        on_frame_stored: Callable[[StoredFrame], None] | None = None,
        novelty_evaluator: Callable[..., tuple[bool, float]] | None = None,
        novelty_threshold: float = 0.06,
    ) -> None:
        if queue_capacity < 1 or worker_count < 1 or dedupe_capacity < 1:
            raise ValueError(
                "Queue capacity, worker count, and dedupe capacity must be positive."
            )
        if novelty_evaluator is not None and not 0 <= novelty_threshold <= 1:
            raise ValueError("Novelty threshold must be between 0 and 1.")
        self.repository = repository
        self.queue: asyncio.Queue[FrameCandidate] = asyncio.Queue(queue_capacity)
        self.worker_count = worker_count
        self.dedupe_capacity = dedupe_capacity
        self._on_frame_stored = on_frame_stored
        self._stats = MultimediaStats()
        self._workers: list[asyncio.Task[None]] = []
        self._accepting = False
        self._shutting_down = False
        # Serializes the storage commit with session closure. Evaluation remains
        # parallelizable; only the potentially durable operation is fenced.
        self._commit_lock = asyncio.Lock()
        self._metadata_writes: set[asyncio.Task[object]] = set()
        self._closed_sessions: OrderedDict[str, None] = OrderedDict()
        self._seen_keys: OrderedDict[str, None] = OrderedDict()
        self._session_stats: OrderedDict[str, MultimediaStats] = OrderedDict()
        self._associations: OrderedDict[str, FrameAssociation] = OrderedDict()
        self._association_events: OrderedDict[str, asyncio.Event] = OrderedDict()
        self._session_generations: OrderedDict[str, int] = OrderedDict()
        self._generation_counter = 0
        self._repository_failure_counts: dict[str, int] = {}
        self._warning_counts: dict[str, int] = {}
        self._novelty_evaluator = novelty_evaluator
        self._novelty_threshold = float(novelty_threshold)
        self._last_stored_images: OrderedDict[str, np.ndarray] = OrderedDict()

    def set_frame_stored_callback(
        self, callback: Callable[[StoredFrame], None] | None
    ) -> None:
        """Install a non-blocking hook for optional post-storage indexing."""
        self._on_frame_stored = callback

    async def start(self) -> None:
        if self._accepting:
            return
        self._shutting_down = False
        self._accepting = True
        self._workers = [
            asyncio.create_task(self._worker(index), name=f"multimedia-worker-{index}")
            for index in range(self.worker_count)
        ]

    async def session_created(self, session_id: str) -> None:
        self._closed_sessions.pop(session_id, None)
        self._session_stats.pop(session_id, None)
        self._generation_counter += 1
        generation = self._generation_counter
        self._session_generations[session_id] = generation
        self._session_generations.move_to_end(session_id)
        while len(self._session_generations) > self.dedupe_capacity:
            self._session_generations.popitem(last=False)
        self._forget_session_associations(session_id)
        self._last_stored_images.pop(session_id, None)
        self._seen_keys = OrderedDict(
            (key, value)
            for key, value in self._seen_keys.items()
            if not key.startswith(f"{session_id}:")
        )
        self._session_statistics(session_id)

    def submit_sample(
        self,
        session_id: str,
        captured_at: datetime,
        image_bgr: np.ndarray,
    ) -> bool:
        """Copy and enqueue without awaiting filesystem/database work."""
        if (
            not self._accepting
            or self._shutting_down
            or session_id in self._closed_sessions
        ):
            return False
        try:
            candidate_key = candidate_key_for(session_id, captured_at)
        except InvalidFrameError:
            self._increment(session_id, "failed")
            return False
        if candidate_key in self._seen_keys:
            self._increment(session_id, "duplicates")
            return False
        try:
            candidate = FrameCandidate(
                session_id=session_id,
                captured_at=captured_at,
                image_bgr=image_bgr,
                candidate_key=candidate_key,
                generation=self._session_generation(session_id),
            )
        except InvalidFrameError:
            self._increment(session_id, "failed")
            self._log_rate_limited_warning(
                "invalid_frame",
                "Rejected invalid multimedia frame",
            )
            return False
        try:
            self.queue.put_nowait(candidate)
        except asyncio.QueueFull:
            self._increment(session_id, "dropped")
            self._set_association(candidate, "dropped")
            self._log_rate_limited_warning(
                "queue_full",
                "Dropped multimedia candidate because queue is full",
            )
            return False
        self._remember_key(candidate_key)
        self._set_association(candidate, "pending")
        self._increment(session_id, "candidates_received")
        logger.debug("Queued multimedia candidate session=%s", session_id)
        return True

    def get_frame_association(
        self, session_id: str, captured_at: datetime
    ) -> FrameAssociation | None:
        """Return the exact candidate state, never a nearest stored frame."""
        try:
            key = candidate_key_for(session_id, captured_at)
        except InvalidFrameError:
            return None
        association = self._associations.get(key)
        if association is not None:
            self._associations.move_to_end(key)
        return association

    def get_source_frame(
        self, session_id: str, captured_at: datetime
    ) -> SourceFrameReference | None:
        association = self.get_frame_association(session_id, captured_at)
        return association.source if association and association.status == "stored" else None

    def source_is_current(self, source: SourceFrameReference) -> bool:
        """Check that an optional analysis write still belongs to a live generation."""
        if self._shutting_down or source.session_id in self._closed_sessions:
            return False
        association = self.get_frame_association(source.session_id, source.captured_at)
        return bool(
            association
            and association.status == "stored"
            and association.source == source
        )

    async def wait_for_source_frame(
        self,
        session_id: str,
        captured_at: datetime,
        timeout_seconds: float = 0.0,
    ) -> SourceFrameReference | None:
        """Wait for this exact candidate, if it is still retained."""
        try:
            key = candidate_key_for(session_id, captured_at)
        except InvalidFrameError:
            return None
        association = self._associations.get(key)
        event = self._association_events.get(key)
        if association is None or event is None:
            return None
        if not event.is_set() and timeout_seconds > 0:
            try:
                await asyncio.wait_for(event.wait(), timeout=timeout_seconds)
            except asyncio.TimeoutError:
                return None
        association = self._associations.get(key)
        return association.source if association and association.status == "stored" else None

    async def end_session(self, session_id: str) -> None:
        """Fence future storage after any storage call already in progress."""
        async with self._commit_lock:
            if session_id in self._closed_sessions:
                return
            self._remember_closed_session(session_id)
            self._increment(session_id, "session_ended")
            self._last_stored_images.pop(session_id, None)
            self._log_session_summary(session_id)

    async def run_metadata_write(
        self,
        source: SourceFrameReference,
        operation: Callable[[], _WriteResult],
    ) -> _WriteResult | None:
        """Run one exact-frame metadata write behind the session commit fence.

        The synchronous operation is tracked until its worker thread completes.
        If the awaiting task is cancelled, cancellation is delayed until that
        thread finishes so session closure and application shutdown cannot claim
        completion while a database write may still commit.
        """
        async with self._commit_lock:
            if not self.source_is_current(source):
                return None
            task = asyncio.create_task(asyncio.to_thread(operation))
            self._metadata_writes.add(task)
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                await asyncio.shield(task)
                raise
            finally:
                if task.done():
                    self._metadata_writes.discard(task)

    async def wait_for_metadata_writes(self) -> None:
        """Wait for all tracked synchronous metadata writes to finish."""
        while self._metadata_writes:
            await asyncio.gather(*tuple(self._metadata_writes), return_exceptions=True)

    async def shutdown(self) -> None:
        self._accepting = False
        # asyncio cancellation cannot stop a call already running in a Python
        # thread. This flag prevents a completed evaluation from starting a new
        # store operation while shutdown is in progress.
        self._shutting_down = True
        # Bounded policy: discard queued work and cancel worker tasks. A
        # synchronous repository call already running in a thread may finish
        # afterwards; a real durable adapter must provide its own shutdown fence.
        while not self.queue.empty():
            try:
                candidate = self.queue.get_nowait()
                self.queue.task_done()
                self._increment(candidate.session_id, "dropped")
                self._set_association(candidate, "dropped")
            except asyncio.QueueEmpty:
                break
        for worker in self._workers:
            worker.cancel()
        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()
        await self.wait_for_metadata_writes()
        self._last_stored_images.clear()

    def statistics(self) -> dict[str, int]:
        values = asdict(self._stats)
        values["queue_size"] = self.queue.qsize()
        return values

    async def _worker(self, index: int) -> None:
        while True:
            candidate = await self.queue.get()
            try:
                if (
                    self._shutting_down
                    or candidate.session_id in self._closed_sessions
                ):
                    self._increment(candidate.session_id, "dropped")
                    self._set_association(candidate, "dropped")
                    continue
                evaluation = await asyncio.to_thread(
                    self.repository.evaluate_frame, candidate
                )
                if not evaluation.accepted:
                    self._increment(candidate.session_id, "rejected")
                    self._set_association(candidate, "rejected")
                    logger.debug(
                        "Rejected multimedia frame session=%s reason=%s",
                        candidate.session_id,
                        evaluation.rejection_reason,
                    )
                    continue
                self._increment(candidate.session_id, "accepted")
                logger.debug("Accepted multimedia frame session=%s", candidate.session_id)
                async with self._commit_lock:
                    if (
                        self._shutting_down
                        or candidate.session_id in self._closed_sessions
                        or self._session_generations.get(candidate.session_id, 0)
                        != candidate.generation
                    ):
                        self._increment(candidate.session_id, "dropped")
                        self._set_association(candidate, "dropped")
                        continue
                    if self._novelty_evaluator is not None:
                        previous = self._last_stored_images.get(candidate.session_id)
                        is_novel, novelty_score = await asyncio.to_thread(
                            self._novelty_evaluator,
                            evaluation.processed_image_bgr,
                            previous,
                            self._novelty_threshold,
                        )
                        if not is_novel:
                            self._increment(candidate.session_id, "rejected")
                            self._increment(candidate.session_id, "novelty_rejected")
                            self._set_association(candidate, "rejected")
                            logger.debug(
                                "Rejected non-novel multimedia frame session=%s score=%.4f",
                                candidate.session_id,
                                novelty_score,
                            )
                            continue
                    stored = await asyncio.to_thread(self.repository.store_frame, evaluation)
                    if (
                        stored.session_id != candidate.session_id
                        or stored.captured_at != candidate.captured_at
                    ):
                        raise RepositoryError("Repository returned a mismatched source frame.")
                    stored = replace(stored, generation=candidate.generation)
                    source = SourceFrameReference(
                        session_id=candidate.session_id,
                        captured_at=candidate.captured_at,
                        candidate_key=candidate.candidate_key,
                        frame_id=stored.frame_id,
                        width=stored.width,
                        height=stored.height,
                    )
                    self._increment(candidate.session_id, "stored")
                    if self._novelty_evaluator is not None:
                        self._last_stored_images[candidate.session_id] = (
                            evaluation.processed_image_bgr.copy()
                        )
                        self._last_stored_images.move_to_end(candidate.session_id)
                        while len(self._last_stored_images) > self.dedupe_capacity:
                            self._last_stored_images.popitem(last=False)
                    self._set_association(candidate, "stored", source)
                    callback = self._on_frame_stored
                    if callback is not None:
                        try:
                            callback(stored)
                        except Exception:
                            logger.exception("Optional frame-indexing hook failed")
                    logger.debug(
                        "Stored multimedia frame session=%s frame_id=%s",
                        candidate.session_id,
                        stored.frame_id,
                    )
            except (RepositoryError, InvalidFrameError) as exc:
                self._increment(candidate.session_id, "failed")
                self._set_association(candidate, "failed")
                self._log_repository_failure(exc)
            except asyncio.CancelledError:
                self._increment(candidate.session_id, "cancelled")
                self._set_association(candidate, "dropped")
                raise
            except Exception:
                self._increment(candidate.session_id, "failed")
                self._set_association(candidate, "failed")
                logger.exception("Unexpected multimedia worker failure %s", index)
            finally:
                self.queue.task_done()

    def _remember_key(self, key: str) -> None:
        self._seen_keys[key] = None
        self._seen_keys.move_to_end(key)
        while len(self._seen_keys) > self.dedupe_capacity:
            self._seen_keys.popitem(last=False)

    def _session_generation(self, session_id: str) -> int:
        generation = self._session_generations.get(session_id)
        if generation is None:
            self._generation_counter += 1
            generation = self._generation_counter
        self._session_generations[session_id] = generation
        self._session_generations.move_to_end(session_id)
        while len(self._session_generations) > self.dedupe_capacity:
            self._session_generations.popitem(last=False)
        return generation

    def _set_association(
        self,
        candidate: FrameCandidate,
        status: FrameAssociationStatus,
        source: SourceFrameReference | None = None,
    ) -> None:
        existing = self._associations.get(candidate.candidate_key)
        if existing is not None and existing.generation > candidate.generation:
            # A late completion from an older reuse of the same session/timestamp
            # must never overwrite the newer generation's source reference.
            return
        association = FrameAssociation(
            session_id=candidate.session_id,
            captured_at=candidate.captured_at,
            candidate_key=candidate.candidate_key,
            status=status,
            source=source,
            generation=candidate.generation,
        )
        self._associations[candidate.candidate_key] = association
        self._associations.move_to_end(candidate.candidate_key)
        event = self._association_events.setdefault(
            candidate.candidate_key, asyncio.Event()
        )
        if status != "pending":
            event.set()
        self._trim_associations()

    def _trim_associations(self) -> None:
        while len(self._associations) > self.dedupe_capacity:
            key, _ = self._associations.popitem(last=False)
            event = self._association_events.pop(key, None)
            if event is not None:
                event.set()

    def _forget_session_associations(self, session_id: str) -> None:
        keys = [
            key
            for key, association in self._associations.items()
            if association.session_id == session_id
        ]
        for key in keys:
            self._associations.pop(key, None)
            event = self._association_events.pop(key, None)
            if event is not None:
                event.set()

    def _remember_closed_session(self, session_id: str) -> None:
        self._closed_sessions[session_id] = None
        self._closed_sessions.move_to_end(session_id)
        while len(self._closed_sessions) > self.dedupe_capacity:
            self._closed_sessions.popitem(last=False)

    def _session_statistics(self, session_id: str) -> MultimediaStats:
        stats = self._session_stats.get(session_id)
        if stats is None:
            stats = MultimediaStats()
            self._session_stats[session_id] = stats
        self._session_stats.move_to_end(session_id)
        while len(self._session_stats) > self.dedupe_capacity:
            self._session_stats.popitem(last=False)
        return stats

    def _increment(self, session_id: str, counter: str) -> None:
        setattr(self._stats, counter, getattr(self._stats, counter) + 1)
        session_stats = self._session_statistics(session_id)
        setattr(session_stats, counter, getattr(session_stats, counter) + 1)

    def _log_session_summary(self, session_id: str) -> None:
        stats = self._session_statistics(session_id)
        logger.info(
            "Multimedia session closing snapshot session=%s received=%d accepted=%d "
            "rejected=%d stored=%d dropped=%d failed=%d",
            session_id,
            stats.candidates_received,
            stats.accepted,
            stats.rejected,
            stats.stored,
            stats.dropped,
            stats.failed,
        )

    def _log_rate_limited_warning(self, event: str, message: str) -> None:
        occurrence = self._warning_counts.get(event, 0) + 1
        self._warning_counts[event] = occurrence
        if occurrence == 1 or occurrence % 10 == 0:
            logger.warning("%s (occurrence %d)", message, occurrence)

    def _log_repository_failure(self, exc: Exception) -> None:
        """Expose a safe root-cause class without flooding a live stream log."""
        root_cause = exc.__cause__ or exc
        failure_key = f"{type(exc).__name__}:{type(root_cause).__name__}"
        occurrence = self._repository_failure_counts.get(failure_key, 0) + 1
        self._repository_failure_counts[failure_key] = occurrence
        if occurrence == 1 or occurrence % 10 == 0:
            logger.warning(
                "Multimedia repository failed (%s; root cause %s; occurrence %d)",
                type(exc).__name__,
                type(root_cause).__name__,
                occurrence,
            )
