import asyncio
import threading
from datetime import datetime, timezone

import numpy as np

from app.multimedia.contracts import FrameEvaluation, StoredFrame
from app.multimedia.coordinator import MultimediaCoordinator


def frame() -> np.ndarray:
    value = np.zeros((8, 10, 3), dtype=np.uint8)
    value[::2, ::2] = 255
    return value


def captured(second: int) -> datetime:
    return datetime(2026, 1, 1, 0, 0, second, tzinfo=timezone.utc)


class OutOfOrderRepository:
    def __init__(self) -> None:
        self.started = {second: threading.Event() for second in range(16)}
        self.release = {second: threading.Event() for second in range(16)}

    def evaluate_frame(self, candidate):
        return FrameEvaluation(candidate, candidate.image_bgr, 10.0, True)

    def store_frame(self, evaluation):
        second = evaluation.candidate.captured_at.second
        self.started[second].set()
        self.release[second].wait(timeout=2)
        return StoredFrame(
            frame_id=f"db-{evaluation.candidate.session_id}-{second}",
            session_id=evaluation.candidate.session_id,
            captured_at=evaluation.candidate.captured_at,
            media_key=f"frames/db-{second}.jpg",
            width=evaluation.processed_image_bgr.shape[1],
            height=evaluation.processed_image_bgr.shape[0],
        )

    def get_frame(self, frame_id):
        raise NotImplementedError


class BlockingEvaluationRepository(OutOfOrderRepository):
    def __init__(self) -> None:
        super().__init__()
        self.evaluation_started = threading.Event()
        self.release_evaluation = threading.Event()

    def evaluate_frame(self, candidate):
        self.evaluation_started.set()
        self.release_evaluation.wait(timeout=2)
        return super().evaluate_frame(candidate)


def test_exact_source_references_remain_keyed_per_candidate() -> None:
    async def scenario() -> None:
        repository = OutOfOrderRepository()
        coordinator = MultimediaCoordinator(repository, worker_count=2)
        await coordinator.start()
        assert coordinator.submit_sample("session-a", captured(0), frame())
        assert coordinator.submit_sample("session-a", captured(1), frame())
        repository.release[0].set()
        repository.release[1].set()
        first = await coordinator.wait_for_source_frame("session-a", captured(0), 2)
        second = await coordinator.wait_for_source_frame("session-a", captured(1), 2)
        assert first is not None and first.frame_id == "db-session-a-0"
        assert second is not None and second.frame_id == "db-session-a-1"
        assert first.captured_at == captured(0)
        assert second.captured_at == captured(1)
        assert first.width == 10 and first.height == 8
        await coordinator.queue.join()
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_same_timestamp_isolated_between_sessions() -> None:
    async def scenario() -> None:
        repository = OutOfOrderRepository()
        repository.release[0].set()
        repository.release[1].set()
        coordinator = MultimediaCoordinator(repository, worker_count=2)
        await coordinator.start()
        assert coordinator.submit_sample("session-a", captured(0), frame())
        assert coordinator.submit_sample("session-b", captured(0), frame())
        await coordinator.queue.join()
        assert coordinator.get_source_frame("session-a", captured(0)).frame_id == "db-session-a-0"
        assert coordinator.get_source_frame("session-b", captured(0)).frame_id == "db-session-b-0"
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_rejected_and_failed_candidates_have_no_source_reference() -> None:
    class RejectingRepository(OutOfOrderRepository):
        def evaluate_frame(self, candidate):
            return FrameEvaluation(candidate, candidate.image_bgr, 0.0, False, "blur")

    async def scenario() -> None:
        coordinator = MultimediaCoordinator(RejectingRepository())
        await coordinator.start()
        assert coordinator.submit_sample("session-a", captured(0), frame())
        await coordinator.queue.join()
        state = coordinator.get_frame_association("session-a", captured(0))
        assert state is not None and state.status == "rejected" and state.source is None
        assert coordinator.get_source_frame("session-a", captured(0)) is None
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_session_close_fences_late_storage_and_registry_is_bounded() -> None:
    class BlockingEvaluationRepository(OutOfOrderRepository):
        def __init__(self) -> None:
            super().__init__()
            self.evaluation_started = threading.Event()
            self.release_evaluation = threading.Event()

        def evaluate_frame(self, candidate):
            self.evaluation_started.set()
            self.release_evaluation.wait(timeout=2)
            return super().evaluate_frame(candidate)

    async def scenario() -> None:
        repository = BlockingEvaluationRepository()
        coordinator = MultimediaCoordinator(repository, dedupe_capacity=2)
        await coordinator.start()
        assert coordinator.submit_sample("session-a", captured(0), frame())
        assert await asyncio.to_thread(repository.evaluation_started.wait, 1)
        await coordinator.end_session("session-a")
        repository.release_evaluation.set()
        await coordinator.queue.join()
        assert coordinator.get_source_frame("session-a", captured(0)) is None

        repository.release[1].set()
        for second in range(3):
            assert coordinator.submit_sample("session-b", captured(second), frame())
        await coordinator.queue.join()
        assert coordinator.get_frame_association("session-b", captured(0)) is None
        assert coordinator.get_source_frame("session-b", captured(2)) is not None
        await coordinator.shutdown()

    asyncio.run(scenario())


class BlockingStoreRepository(OutOfOrderRepository):
    def __init__(self) -> None:
        super().__init__()
        self.store_started = threading.Event()
        self.release_store = threading.Event()
        self.store_finished = threading.Event()

    def store_frame(self, evaluation):
        self.store_started.set()
        self.release_store.wait(timeout=2)
        try:
            return super().store_frame(evaluation)
        finally:
            self.store_finished.set()


def test_pending_association_resolves_after_storage() -> None:
    async def scenario() -> None:
        repository = BlockingStoreRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        assert coordinator.submit_sample("pending", captured(0), frame())
        assert await asyncio.to_thread(repository.store_started.wait, 1)
        state = coordinator.get_frame_association("pending", captured(0))
        assert state is not None and state.status == "pending"
        assert await coordinator.wait_for_source_frame("pending", captured(0), 0.01) is None
        repository.release_store.set()
        repository.release[0].set()
        source = await coordinator.wait_for_source_frame("pending", captured(0), 1)
        assert source is not None
        await coordinator.queue.join()
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_queue_overflow_has_explicit_dropped_state_without_source() -> None:
    async def scenario() -> None:
        repository = BlockingEvaluationRepository()
        coordinator = MultimediaCoordinator(repository, queue_capacity=1)
        await coordinator.start()
        assert coordinator.submit_sample("overflow", captured(0), frame())
        assert await asyncio.to_thread(repository.evaluation_started.wait, 1)
        assert coordinator.submit_sample("overflow", captured(1), frame())
        assert not coordinator.submit_sample("overflow", captured(2), frame())
        dropped = coordinator.get_frame_association("overflow", captured(2))
        assert dropped is not None and dropped.status == "dropped"
        assert coordinator.get_source_frame("overflow", captured(2)) is None
        repository.release_evaluation.set()
        await coordinator.queue.join()
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_storage_failure_marks_candidate_failed_and_cleans_reference() -> None:
    class FailingStore(OutOfOrderRepository):
        def store_frame(self, evaluation):
            raise RuntimeError("storage failure")

    async def scenario() -> None:
        coordinator = MultimediaCoordinator(FailingStore())
        await coordinator.start()
        assert coordinator.submit_sample("failed", captured(0), frame())
        await coordinator.queue.join()
        state = coordinator.get_frame_association("failed", captured(0))
        assert state is not None and state.status == "failed" and state.source is None
        assert coordinator.get_source_frame("failed", captured(0)) is None
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_shutdown_drops_pending_storage_without_publishing_late_reference() -> None:
    async def scenario() -> None:
        repository = BlockingStoreRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        assert coordinator.submit_sample("shutdown", captured(0), frame())
        assert await asyncio.to_thread(repository.store_started.wait, 1)
        await coordinator.shutdown()
        state = coordinator.get_frame_association("shutdown", captured(0))
        assert state is not None and state.status == "dropped"
        repository.release_store.set()
        repository.release[0].set()
        assert await asyncio.to_thread(repository.store_finished.wait, 1)
        assert coordinator.get_source_frame("shutdown", captured(0)) is None

    asyncio.run(scenario())


def test_session_reuse_generation_rejects_late_old_completion() -> None:
    class GenerationRaceRepository(BlockingStoreRepository):
        def __init__(self) -> None:
            super().__init__()
            self.evaluation_started = threading.Event()
            self.release_first_evaluation = threading.Event()
            self._evaluation_count = 0
            self._count_lock = threading.Lock()

        def evaluate_frame(self, candidate):
            with self._count_lock:
                self._evaluation_count += 1
                first = self._evaluation_count == 1
            if first:
                self.evaluation_started.set()
                self.release_first_evaluation.wait(timeout=2)
            return super(BlockingStoreRepository, self).evaluate_frame(candidate)

    async def scenario() -> None:
        repository = GenerationRaceRepository()
        coordinator = MultimediaCoordinator(repository, worker_count=2)
        await coordinator.start()
        await coordinator.session_created("reused")
        assert coordinator.submit_sample("reused", captured(0), frame())
        assert await asyncio.to_thread(repository.evaluation_started.wait, 1)
        await coordinator.end_session("reused")
        await coordinator.session_created("reused")
        assert coordinator.submit_sample("reused", captured(0), frame())
        repository.release_first_evaluation.set()
        repository.release_store.set()
        repository.release[0].set()
        await coordinator.queue.join()
        source = coordinator.get_source_frame("reused", captured(0))
        assert source is not None
        assert source.frame_id == "db-reused-0"
        state = coordinator.get_frame_association("reused", captured(0))
        assert state is not None and state.status == "stored"
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_exact_timestamp_lookup_does_not_use_nearest_frame() -> None:
    async def scenario() -> None:
        repository = OutOfOrderRepository()
        repository.release[0].set()
        repository.release[2].set()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        assert coordinator.submit_sample("exact", captured(0), frame())
        assert coordinator.submit_sample("exact", captured(2), frame())
        await coordinator.queue.join()
        assert coordinator.get_source_frame("exact", captured(1)) is None
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_concurrent_source_reads_return_one_exact_identity() -> None:
    async def scenario() -> None:
        repository = OutOfOrderRepository()
        repository.release[0].set()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        assert coordinator.submit_sample("concurrent", captured(0), frame())
        await coordinator.queue.join()
        sources = await asyncio.gather(*(
            coordinator.wait_for_source_frame("concurrent", captured(0), 1)
            for _ in range(20)
        ))
        assert {source.frame_id for source in sources if source is not None} == {
            "db-concurrent-0"
        }
        await coordinator.shutdown()

    asyncio.run(scenario())
