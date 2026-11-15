"""Opt-in, non-destructive validation of the real multimedia integration.

Run with ``WALKLIN_RUN_POSTGRES_INTEGRATION=1`` only when the local Docker
PostgreSQL instance and its ignored ``multimedia/.env`` credentials are ready.
The test creates uniquely named validation records and never resets data.
"""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import numpy as np
import pytest

from app.multimedia.contracts import FrameCandidate
from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.postgres_repository import PostgresMultimediaRepository


pytestmark = pytest.mark.skipif(
    os.getenv("WALKLIN_RUN_POSTGRES_INTEGRATION") != "1",
    reason="Set WALKLIN_RUN_POSTGRES_INTEGRATION=1 to use local Docker PostgreSQL.",
)


def _image() -> np.ndarray:
    image = np.zeros((192, 256, 3), dtype=np.uint8)
    image[::4, ::4] = (255, 255, 255)
    image[1::4, 1::4] = (64, 128, 192)
    return image


def test_real_coordinator_persists_application_sessions_and_reads_back() -> None:
    async def scenario() -> None:
        first_session = f"postgres-integration-{uuid4()}"
        second_session = f"postgres-integration-{uuid4()}"
        captured_at = datetime.now(timezone.utc).replace(microsecond=135791)
        repository = PostgresMultimediaRepository()
        coordinator = MultimediaCoordinator(repository, queue_capacity=4)
        await coordinator.start()
        try:
            await coordinator.session_created(first_session)
            await coordinator.session_created(second_session)
            assert coordinator.submit_sample(first_session, captured_at, _image())
            assert coordinator.submit_sample(
                first_session, captured_at + timedelta(microseconds=1), _image()
            )
            assert coordinator.submit_sample(second_session, captured_at, _image())
            await coordinator.queue.join()
            assert coordinator.statistics()["stored"] == 3
            assert coordinator.statistics()["failed"] == 0

            from database.connection import get_connection

            connection = get_connection()
            try:
                with connection.cursor() as cursor:
                    cursor.execute(
                        "SELECT frame_id FROM frames "
                        "WHERE session_id = %s AND captured_at = %s",
                        (first_session, captured_at),
                    )
                    row = cursor.fetchone()
                assert row is not None
            finally:
                connection.close()

            original_frame_id = str(row[0])
            duplicate = FrameCandidate(
                session_id=first_session,
                captured_at=captured_at,
                image_bgr=_image(),
                candidate_key=f"retry:{first_session}:{captured_at.isoformat()}",
            )
            duplicate_stored = repository.store_frame(repository.evaluate_frame(duplicate))
            assert duplicate_stored.frame_id == original_frame_id
            assert duplicate_stored.captured_at == captured_at

            retrieved = repository.get_frame(original_frame_id)
            assert retrieved.stored.session_id == first_session
            assert retrieved.stored.captured_at == captured_at
            assert retrieved.image_bgr.shape == (192, 256, 3)
        finally:
            await coordinator.shutdown()

    asyncio.run(scenario())
