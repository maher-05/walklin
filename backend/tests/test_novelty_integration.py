from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import numpy as np

from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.mock_repository import MockMultimediaRepository


def _frame(value: int) -> np.ndarray:
    image = np.zeros((16, 16, 3), dtype=np.uint8)
    image[:, 8:, :] = value
    return image


def _evaluator(current: np.ndarray, previous: np.ndarray | None, threshold: float) -> tuple[bool, float]:
    if previous is None:
        return True, 1.0
    score = float(np.mean(np.abs(current.astype(np.float32) - previous)) / 255.0)
    return score >= threshold, score


def test_novelty_rejection_and_session_isolation() -> None:
    async def scenario() -> None:
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository, novelty_evaluator=_evaluator, novelty_threshold=0.06)
        await coordinator.start()
        await coordinator.session_created("session-a")
        base = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert coordinator.submit_sample("session-a", base, _frame(100))
        assert coordinator.submit_sample("session-a", base + timedelta(seconds=1), _frame(100))
        await coordinator.queue.join()
        assert coordinator.statistics()["stored"] == 1
        assert coordinator.statistics()["novelty_rejected"] == 1

        await coordinator.session_created("session-b")
        assert coordinator.submit_sample("session-b", base, _frame(100))
        await coordinator.queue.join()
        assert coordinator.statistics()["stored"] == 2
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_failed_store_does_not_advance_novelty_history() -> None:
    async def scenario() -> None:
        repository = MockMultimediaRepository(fail_store=True)
        coordinator = MultimediaCoordinator(repository, novelty_evaluator=_evaluator)
        await coordinator.start()
        await coordinator.session_created("failed-session")
        timestamp = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert coordinator.submit_sample("failed-session", timestamp, _frame(100))
        await coordinator.queue.join()
        repository.fail_store = False
        assert coordinator.submit_sample("failed-session", timestamp + timedelta(seconds=1), _frame(100))
        await coordinator.queue.join()
        assert coordinator.statistics()["failed"] == 1
        assert coordinator.statistics()["stored"] == 1
        assert coordinator.statistics()["novelty_rejected"] == 0
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_session_close_clears_novelty_reference() -> None:
    async def scenario() -> None:
        repository = MockMultimediaRepository()
        coordinator = MultimediaCoordinator(repository, novelty_evaluator=_evaluator)
        await coordinator.start()
        timestamp = datetime(2026, 1, 1, tzinfo=timezone.utc)
        await coordinator.session_created("reused-session")
        assert coordinator.submit_sample("reused-session", timestamp, _frame(100))
        await coordinator.queue.join()
        await coordinator.end_session("reused-session")
        await coordinator.session_created("reused-session")
        assert coordinator.submit_sample("reused-session", timestamp, _frame(100))
        await coordinator.queue.join()
        assert coordinator.statistics()["stored"] == 2
        await coordinator.shutdown()

    asyncio.run(scenario())
