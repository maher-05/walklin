import asyncio
import threading
from datetime import datetime, timezone

import numpy as np

from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.mock_repository import MockMultimediaRepository
from app.multimedia.runtime import MultimediaRuntime
from app.streaming.manager import StreamManager


def image() -> np.ndarray:
    result = np.zeros((8, 8, 3), dtype=np.uint8)
    result[::2, ::2] = 255
    return result


def submit(coordinator: MultimediaCoordinator, session: str, second: int) -> bool:
    return coordinator.submit_sample(
        session,
        datetime(2026, 1, 1, 0, 0, second, tzinfo=timezone.utc),
        image(),
    )


def test_coordinator_rejects_nonpositive_bounds() -> None:
    repository = MockMultimediaRepository()
    for kwargs in (
        {"queue_capacity": 0},
        {"worker_count": 0},
        {"dedupe_capacity": 0},
    ):
        try:
            MultimediaCoordinator(repository, **kwargs)
        except ValueError:
            pass
        else:
            raise AssertionError("Expected nonpositive coordinator bound to fail")


def test_queue_stores_rejects_and_applies_backpressure() -> None:
    class BlockingRepository(MockMultimediaRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = threading.Event()
            self.release = threading.Event()

        def evaluate_frame(self, candidate):
            self.started.set()
            self.release.wait(timeout=1)
            return super().evaluate_frame(candidate)

    async def scenario() -> None:
        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository, queue_capacity=1)
        await coordinator.start()
        assert submit(coordinator, "session-a", 0)
        assert await asyncio.to_thread(repository.started.wait, 1)
        assert submit(coordinator, "session-a", 1)
        assert not submit(coordinator, "session-a", 2)
        assert coordinator.statistics()["dropped"] == 1
        repository.release.set()
        await coordinator.queue.join()
        stats = coordinator.statistics()
        assert stats["stored"] == 2
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_duplicate_failure_and_ended_session_do_not_reach_storage() -> None:
    async def scenario() -> None:
        repository = MockMultimediaRepository(fail_store=True)
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        assert submit(coordinator, "session-a", 0)
        assert not submit(coordinator, "session-a", 0)
        await coordinator.queue.join()
        assert coordinator.statistics()["duplicates"] == 1
        assert coordinator.statistics()["failed"] == 1

        assert submit(coordinator, "session-ended", 1)
        await coordinator.end_session("session-ended")
        await coordinator.queue.join()
        assert coordinator.statistics()["stored"] == 0
        assert coordinator.statistics()["session_ended"] == 1
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_session_end_waits_for_started_storage_and_fences_later_storage() -> None:
    class BlockingStoreRepository(MockMultimediaRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = threading.Event()
            self.release = threading.Event()
            self.finished = threading.Event()

        def store_frame(self, evaluation):
            self.started.set()
            self.release.wait(timeout=1)
            try:
                return super().store_frame(evaluation)
            finally:
                self.finished.set()

    async def scenario() -> None:
        repository = BlockingStoreRepository()
        coordinator = MultimediaCoordinator(repository, worker_count=2)
        await coordinator.start()
        assert submit(coordinator, "session-a", 0)
        assert await asyncio.to_thread(repository.started.wait, 1)

        ending = asyncio.create_task(coordinator.end_session("session-a"))
        await asyncio.sleep(0)
        assert not ending.done()
        repository.release.set()
        await ending
        assert repository.finished.is_set()
        assert not submit(coordinator, "session-a", 1)
        await coordinator.queue.join()
        assert coordinator.statistics()["stored"] == 1
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_duplicate_multiworker_and_failure_do_not_stop_later_candidate() -> None:
    class FailOnceRepository(MockMultimediaRepository):
        def __init__(self) -> None:
            super().__init__()
            self._fail_next = True

        def store_frame(self, evaluation):
            if self._fail_next:
                self._fail_next = False
                raise RuntimeError("injected one-time failure")
            return super().store_frame(evaluation)

    async def scenario() -> None:
        coordinator = MultimediaCoordinator(FailOnceRepository(), worker_count=2)
        await coordinator.start()
        assert submit(coordinator, "session-a", 0)
        assert not submit(coordinator, "session-a", 0)
        assert submit(coordinator, "session-a", 1)
        await coordinator.queue.join()
        stats = coordinator.statistics()
        assert stats["duplicates"] == 1
        assert stats["failed"] == 1
        assert stats["stored"] == 1
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_shutdown_discards_saturated_queue_without_waiting_for_thread() -> None:
    class BlockingRepository(MockMultimediaRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = threading.Event()
            self.release = threading.Event()
            self.finished = threading.Event()

        def evaluate_frame(self, candidate):
            self.started.set()
            self.release.wait(timeout=1)
            try:
                return super().evaluate_frame(candidate)
            finally:
                self.finished.set()

    async def scenario() -> None:
        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository, queue_capacity=1)
        await coordinator.start()
        assert submit(coordinator, "session-a", 0)
        assert await asyncio.to_thread(repository.started.wait, 1)
        assert submit(coordinator, "session-a", 1)
        await coordinator.shutdown()
        assert coordinator.statistics()["dropped"] >= 1
        assert coordinator.statistics()["cancelled"] == 1
        repository.release.set()
        assert await asyncio.to_thread(repository.finished.wait, 1)

    asyncio.run(scenario())


def test_slow_repository_runs_outside_event_loop_and_shutdown_is_safe() -> None:
    class BlockingRepository(MockMultimediaRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = threading.Event()
            self.release = threading.Event()

        def evaluate_frame(self, candidate):
            self.started.set()
            self.release.wait(timeout=1)
            return super().evaluate_frame(candidate)

    async def scenario() -> None:
        repository = BlockingRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        assert submit(coordinator, "session-a", 0)
        assert await asyncio.to_thread(repository.started.wait, 1)
        # The event loop remains usable while synchronous evaluation is blocked.
        assert coordinator.statistics()["queue_size"] == 0
        repository.release.set()
        await coordinator.queue.join()
        await coordinator.shutdown()
        assert coordinator.statistics()["stored"] == 1

    asyncio.run(scenario())


def test_runtime_modes_are_disabled_by_default_and_mock_is_opt_in(monkeypatch) -> None:
    async def scenario() -> None:
        manager = StreamManager()
        runtime = MultimediaRuntime()
        monkeypatch.delenv("WALKLIN_MULTIMEDIA_MODE", raising=False)
        await runtime.start(manager)
        assert runtime.coordinator is None
        await runtime.shutdown(manager)

        monkeypatch.setenv("WALKLIN_MULTIMEDIA_MODE", "mock")
        await runtime.start(manager)
        assert runtime.coordinator is not None
        assert manager._frame_subscriber is runtime.coordinator
        await runtime.shutdown(manager)
        assert manager._frame_subscriber is None

    asyncio.run(scenario())
