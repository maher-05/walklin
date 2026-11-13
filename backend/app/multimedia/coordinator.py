from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from dataclasses import asdict, dataclass
from datetime import datetime

import numpy as np

from app.multimedia.contracts import (
    FrameCandidate,
    InvalidFrameError,
    MultimediaRepository,
    RepositoryError,
)

logger = logging.getLogger("walklin.multimedia")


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
    ) -> None:
        if queue_capacity < 1 or worker_count < 1 or dedupe_capacity < 1:
            raise ValueError(
                "Queue capacity, worker count, and dedupe capacity must be positive."
            )
        self.repository = repository
        self.queue: asyncio.Queue[FrameCandidate] = asyncio.Queue(queue_capacity)
        self.worker_count = worker_count
        self.dedupe_capacity = dedupe_capacity
        self._stats = MultimediaStats()
        self._workers: list[asyncio.Task[None]] = []
        self._accepting = False
        self._shutting_down = False
        # Serializes the storage commit with session closure. Evaluation remains
        # parallelizable; only the potentially durable operation is fenced.
        self._commit_lock = asyncio.Lock()
        self._closed_sessions: OrderedDict[str, None] = OrderedDict()
        self._seen_keys: OrderedDict[str, None] = OrderedDict()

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
        candidate_key = f"{session_id}:{captured_at.isoformat()}"
        if candidate_key in self._seen_keys:
            self._stats.duplicates += 1
            return False
        try:
            candidate = FrameCandidate(
                session_id=session_id,
                captured_at=captured_at,
                image_bgr=image_bgr,
                candidate_key=candidate_key,
            )
        except InvalidFrameError:
            self._stats.failed += 1
            logger.warning("Rejected invalid multimedia frame for session %s", session_id)
            return False
        try:
            self.queue.put_nowait(candidate)
        except asyncio.QueueFull:
            self._stats.dropped += 1
            logger.warning("Dropped multimedia candidate because queue is full")
            return False
        self._remember_key(candidate_key)
        self._stats.candidates_received += 1
        return True

    async def end_session(self, session_id: str) -> None:
        """Fence future storage after any storage call already in progress."""
        async with self._commit_lock:
            if session_id in self._closed_sessions:
                return
            self._remember_closed_session(session_id)
            self._stats.session_ended += 1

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
                self.queue.get_nowait()
                self.queue.task_done()
                self._stats.dropped += 1
            except asyncio.QueueEmpty:
                break
        for worker in self._workers:
            worker.cancel()
        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()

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
                    self._stats.dropped += 1
                    continue
                evaluation = await asyncio.to_thread(
                    self.repository.evaluate_frame, candidate
                )
                if not evaluation.accepted:
                    self._stats.rejected += 1
                    continue
                self._stats.accepted += 1
                async with self._commit_lock:
                    if (
                        self._shutting_down
                        or candidate.session_id in self._closed_sessions
                    ):
                        self._stats.dropped += 1
                        continue
                    await asyncio.to_thread(self.repository.store_frame, evaluation)
                    self._stats.stored += 1
            except (RepositoryError, InvalidFrameError):
                self._stats.failed += 1
                logger.warning("Multimedia repository failed for a candidate")
            except asyncio.CancelledError:
                self._stats.cancelled += 1
                raise
            except Exception:
                self._stats.failed += 1
                logger.exception("Unexpected multimedia worker failure %s", index)
            finally:
                self.queue.task_done()

    def _remember_key(self, key: str) -> None:
        self._seen_keys[key] = None
        self._seen_keys.move_to_end(key)
        while len(self._seen_keys) > self.dedupe_capacity:
            self._seen_keys.popitem(last=False)

    def _remember_closed_session(self, session_id: str) -> None:
        self._closed_sessions[session_id] = None
        self._closed_sessions.move_to_end(session_id)
        while len(self._closed_sessions) > self.dedupe_capacity:
            self._closed_sessions.popitem(last=False)
