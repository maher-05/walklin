from __future__ import annotations

import asyncio
import concurrent.futures
from datetime import datetime, timezone
import threading
import time

import numpy as np
import pytest

from app.multimedia import embedding_indexer as module
from app.multimedia.contracts import FrameEvaluation, StoredFrame
from app.multimedia.coordinator import MultimediaCoordinator


def stored(frame_id: str = "frame-1", session_id: str = "session-1") -> StoredFrame:
    return StoredFrame(
        frame_id,
        session_id,
        datetime(2026, 1, 1, tzinfo=timezone.utc),
        "storage/frames/test.jpg",
        16,
        16,
    )


class FakeRepository:
    def __init__(self) -> None:
        self.saved: list[tuple[str, list[float]]] = []
        self.saved_event = threading.Event()
        self.block_writes = False
        self.write_started = threading.Event()
        self.release_write = threading.Event()

    def store_embedding(self, frame_id: str, values: list[float]) -> str:
        self.write_started.set()
        if self.block_writes:
            self.release_write.wait(2)
        self.saved.append((frame_id, values))
        self.saved_event.set()
        return "embedding-1"


class FakeWorker:
    def __init__(self, *args: object, result: object = None, pending: bool = False, **kwargs: object) -> None:
        self.result = [0.1] * 512 if result is None else result
        self.pending = pending
        self.closed = False
        self.requests: list[tuple[str, str]] = []

    def request(self, kind: str, value: str, timeout_seconds: float) -> concurrent.futures.Future:
        self.requests.append((kind, value))
        future: concurrent.futures.Future = concurrent.futures.Future()
        if not self.pending:
            future.set_result(self.result)
        return future

    def close(self) -> None:
        self.closed = True

    @property
    def _closed(self) -> bool:
        return self.closed


def make_indexer(monkeypatch: pytest.MonkeyPatch, worker: FakeWorker, *, max_pending: int = 8):
    monkeypatch.setattr(module, "_EmbeddingWorker", lambda *args, **kwargs: worker)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    return module.EmbeddingIndexer(FakeRepository(), max_pending=max_pending)


def wait_for(event: threading.Event, timeout: float = 2) -> None:
    assert event.wait(timeout), "background embedding operation did not complete"


def wait_for_saved_count(repository: FakeRepository, count: int, timeout: float = 2) -> None:
    deadline = time.monotonic() + timeout
    while len(repository.saved) < count and time.monotonic() < deadline:
        time.sleep(0.01)
    assert len(repository.saved) >= count, "background embedding operations did not complete"


def test_missing_dedicated_environment_drops_without_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    indexer = module.EmbeddingIndexer(FakeRepository())
    monkeypatch.setattr(indexer, "_paths", lambda: None)
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    assert indexer.submit(stored()) is False
    indexer.close()


def test_model_loading_failure_is_safe(monkeypatch: pytest.MonkeyPatch) -> None:
    class BrokenWorker:
        def __init__(self, *args: object, **kwargs: object) -> None:
            raise RuntimeError("model unavailable")

    repository = FakeRepository()
    monkeypatch.setattr(module, "_EmbeddingWorker", BrokenWorker)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    indexer = module.EmbeddingIndexer(repository)
    assert indexer.submit(stored()) is True
    deadline = time.monotonic() + 2
    while indexer._pending and time.monotonic() < deadline:
        time.sleep(0.01)
    assert repository.saved == []
    indexer.close()


def test_successful_image_embedding_is_stored_once(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    indexer = make_indexer(monkeypatch, worker)
    assert indexer.submit(stored()) is True
    assert indexer.submit(stored()) is False
    wait_for(indexer.repository.saved_event)
    assert indexer.repository.saved == [("frame-1", [0.1] * 512)]
    indexer.close()


def test_owner_eligibility_rejects_disabled_and_unowned_frames(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    enabled = {"owner-a"}
    owners = {"session-a": "owner-a", "session-b": "owner-b", "legacy": None}
    indexer = module.EmbeddingIndexer(
        FakeRepository(),
        is_eligible=lambda frame: owners.get(frame.session_id) in enabled,
    )
    monkeypatch.setattr(module, "_EmbeddingWorker", lambda *args, **kwargs: worker)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    assert indexer.submit(stored("frame-a", "session-a")) is True
    assert indexer.submit(stored("frame-b", "session-b")) is False
    assert indexer.submit(stored("frame-legacy", "legacy")) is False
    wait_for(indexer.repository.saved_event)
    assert [frame_id for frame_id, _ in indexer.repository.saved] == ["frame-a"]
    indexer.close()


def test_queued_frame_is_dropped_when_owner_is_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    enabled = {"owner-a"}
    owners = {"session-a": "owner-a"}
    repository = FakeRepository()
    indexer = module.EmbeddingIndexer(
        repository,
        is_eligible=lambda frame: owners.get(frame.session_id) in enabled,
    )
    monkeypatch.setattr(module, "_EmbeddingWorker", lambda *args, **kwargs: worker)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    assert indexer.submit(stored("frame-a", "session-a")) is True
    enabled.clear()
    deadline = time.monotonic() + 2
    while indexer._pending and time.monotonic() < deadline:
        time.sleep(0.01)
    assert repository.saved == []
    indexer.close()


def test_stored_frame_remains_indexable_after_normal_session_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A committed frame may finish OpenCLIP after the camera session ends."""

    class Repository(FakeRepository):
        def evaluate_frame(self, candidate):
            return FrameEvaluation(candidate, candidate.image_bgr, 1.0, True)

        def store_frame(self, evaluation):
            return StoredFrame(
                "frame-after-close",
                evaluation.candidate.session_id,
                evaluation.candidate.captured_at,
                "storage/frames/test.jpg",
                16,
                16,
            )

    worker = FakeWorker()
    repository = Repository()
    monkeypatch.setattr(module, "_EmbeddingWorker", lambda *args, **kwargs: worker)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    indexer = module.EmbeddingIndexer(repository)

    async def scenario() -> None:
        coordinator = MultimediaCoordinator(repository, on_frame_stored=indexer.submit)
        await coordinator.start()
        await coordinator.session_created("session-after-close")
        captured_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert coordinator.submit_sample(
            "session-after-close", captured_at, np.zeros((16, 16, 3), dtype=np.uint8)
        )
        await coordinator.queue.join()
        await coordinator.end_session("session-after-close")
        await asyncio.to_thread(wait_for, repository.saved_event)
        assert [frame_id for frame_id, _ in repository.saved] == ["frame-after-close"]
        await coordinator.shutdown()

    try:
        asyncio.run(scenario())
    finally:
        indexer.close()


def test_invalid_embedding_dimensions_never_reach_repository(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker(result=[0.0] * 3)
    indexer = make_indexer(monkeypatch, worker)
    assert indexer.submit(stored()) is True
    deadline = time.monotonic() + 2
    while indexer._pending and time.monotonic() < deadline:
        time.sleep(0.01)
    assert indexer.repository.saved == []
    indexer.close()


def test_submit_does_not_wait_for_slow_worker_startup(monkeypatch: pytest.MonkeyPatch) -> None:
    started = threading.Event()
    release = threading.Event()

    worker = FakeWorker()
    def slow_factory(*args: object, **kwargs: object) -> FakeWorker:
        started.set()
        release.wait(2)
        return worker
    monkeypatch.setattr(module, "_EmbeddingWorker", slow_factory)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    indexer = module.EmbeddingIndexer(FakeRepository())
    async def scenario() -> None:
        began = time.monotonic()
        assert indexer.submit(stored()) is True
        await asyncio.wait_for(asyncio.sleep(0), 0.2)
        assert time.monotonic() - began < 0.2

    asyncio.run(scenario())
    release.set()
    wait_for(indexer.repository.saved_event)
    indexer.close()


def test_simultaneous_frame_and_text_requests_are_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    indexer = make_indexer(monkeypatch, worker, max_pending=3)
    assert indexer.submit(stored("frame-1")) is True
    assert indexer.submit(stored("frame-2")) is True

    async def scenario() -> list[float]:
        return await indexer.text_embedding("two frames")

    result = asyncio.run(scenario())
    assert len(result) == 512
    wait_for_saved_count(indexer.repository, 2)
    assert {item[0] for item in indexer.repository.saved} == {"frame-1", "frame-2"}
    indexer.close()


def test_repository_write_is_not_on_submit_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    indexer = make_indexer(monkeypatch, worker)
    indexer.repository.block_writes = True
    assert indexer.submit(stored()) is True
    assert indexer.repository.write_started.wait(2)
    assert indexer.repository.saved == []
    indexer.repository.release_write.set()
    wait_for(indexer.repository.saved_event)
    indexer.close()


def test_failed_submission_can_be_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    class FlakyWorker(FakeWorker):
        attempts = 0

        def request(self, kind: str, value: str, timeout_seconds: float) -> concurrent.futures.Future:
            self.attempts += 1
            if self.attempts == 1:
                raise BrokenPipeError("closed")
            return super().request(kind, value, timeout_seconds)

    worker = FlakyWorker()
    indexer = make_indexer(monkeypatch, worker)
    assert indexer.submit(stored()) is True
    deadline = time.monotonic() + 2
    while indexer._pending and time.monotonic() < deadline:
        time.sleep(0.01)
    assert indexer.submit(stored()) is True
    wait_for(indexer.repository.saved_event)
    indexer.close()


def test_worker_startup_failure_is_recoverable(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    attempts = 0

    def factory(*args: object, **kwargs: object) -> FakeWorker:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise TimeoutError("startup")
        return worker

    monkeypatch.setattr(module, "_EmbeddingWorker", factory)
    monkeypatch.setattr(module.EmbeddingIndexer, "_paths", staticmethod(lambda: (object(), object())))
    monkeypatch.setattr(module.Path, "is_file", lambda _path: True)
    indexer = module.EmbeddingIndexer(FakeRepository())
    assert indexer.submit(stored()) is True
    deadline = time.monotonic() + 2
    while indexer._pending and time.monotonic() < deadline:
        time.sleep(0.01)
    assert indexer.submit(stored()) is True
    wait_for(indexer.repository.saved_event)
    indexer.close()


def test_close_fences_inflight_repository_write(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    indexer = make_indexer(monkeypatch, worker)
    indexer.repository.block_writes = True
    assert indexer.submit(stored()) is True
    assert indexer.repository.write_started.wait(2)
    closer = threading.Thread(target=indexer.close)
    closer.start()
    time.sleep(0.05)
    assert closer.is_alive()
    indexer.repository.release_write.set()
    closer.join(2)
    assert not closer.is_alive()
    assert len(indexer.repository.saved) == 1


def test_paths_outside_frames_are_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    indexer = make_indexer(monkeypatch, worker)
    outside = StoredFrame("outside", "session-1", datetime.now(timezone.utc), "README.md", 1, 1)
    assert indexer.submit(outside) is False
    indexer.close()


def test_text_worker_timeout_is_bounded_and_closes_worker(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker(pending=True)
    indexer = make_indexer(monkeypatch, worker)
    indexer._request_timeout = 0.01

    async def scenario() -> None:
        with pytest.raises(RuntimeError, match="timed out"):
            await indexer.text_embedding("a chair")

    asyncio.run(scenario())
    assert worker.closed is True
    indexer.close()


def test_text_embedding_success_returns_normalized_dimension(monkeypatch: pytest.MonkeyPatch) -> None:
    worker = FakeWorker()
    indexer = make_indexer(monkeypatch, worker)

    async def scenario() -> list[float]:
        return await indexer.text_embedding("a chair")

    result = asyncio.run(scenario())
    assert len(result) == 512
    indexer.close()
