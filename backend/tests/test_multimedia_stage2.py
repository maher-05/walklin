import asyncio
from datetime import datetime, timezone

import pytest

from app.api.multimedia import MultimediaSearchRequest, search_multimedia
from app.api.sessions import SessionResponse, SessionStatus, sessions
from app.core.auth import PairedClient
from app.multimedia.postgres_repository import (
    PostgresMultimediaFunctions,
    PostgresMultimediaRepository,
)
from app.multimedia.runtime import multimedia_runtime


def test_postgres_adapter_exposes_analysis_and_retrieval_contracts() -> None:
    calls: list[tuple] = []
    functions = PostgresMultimediaFunctions(
        evaluate_frame=lambda image: (image, 1.0, True),
        store_frame=lambda *args: (1, "storage/frames/1.jpg"),
        get_frame=lambda frame_id: None,
        load_image=lambda path: None,
        save_ocr=lambda *args: calls.append(("ocr", *args)) or 7,
        save_object=lambda *args: calls.append(("object", *args)) or 8,
        save_embedding=lambda *args: calls.append(("embedding", *args)) or 9,
        search_multimedia_frames=lambda *args, **kwargs: [{"frame_id": 1}],
    )
    repository = PostgresMultimediaRepository(functions)

    assert repository.store_ocr("1", "actual text", None, None) == "7"
    assert repository.store_object("1", "cup", 0.8, [1, 2, 4, 5]) == "8"
    assert repository.store_embedding("1", [0.0] * 512) == "9"
    assert repository.search_multimedia_frames([0.0] * 512, "cup", 3, "session") == [
        {"frame_id": 1}
    ]
    assert calls[0] == ("ocr", "1", "actual text", None, None)


def test_integer_bbox_policy_is_deterministic_and_rejects_bounds() -> None:
    assert multimedia_runtime._integer_bbox([1.1, 2.9, 9.01, 7.01], 10, 8) == [1, 2, 10, 8]
    assert multimedia_runtime._integer_bbox([-1, 0, 3, 3], 10, 8) is None
    assert multimedia_runtime._integer_bbox([4, 4, 4, 5], 10, 8) is None
    assert multimedia_runtime._integer_bbox([0, 0, float("nan"), 5], 10, 8) is None


def test_historical_search_requires_session_ownership() -> None:
    class FakeIndexer:
        async def text_embedding(self, query):
            return [0.0] * 512

    class FakeRepository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [
                {
                    "frame_id": 12,
                    "session_id": "owned-session",
                    "captured_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
                    "semantic_similarity": 0.5,
                    "ocr_texts": ["cup"],
                    "object_labels": ["cup"],
                    "ocr_match": True,
                    "object_match": True,
                    "combined_score": 0.9,
                    "image_path": "storage/frames/private.jpg",
                }
            ]

    class FakeCoordinator:
        repository = FakeRepository()

    async def scenario() -> None:
        original_coordinator = multimedia_runtime.coordinator
        original_indexer = multimedia_runtime.embedding_indexer
        sessions["owned-session"] = SessionResponse(
            session_id="owned-session",
            device_id="device-a",
            language="en",
            source_type="phone",
            status=SessionStatus.ENDED,
            started_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        )
        multimedia_runtime.coordinator = FakeCoordinator()
        multimedia_runtime.embedding_indexer = FakeIndexer()
        try:
            owner = PairedClient("device-a", "phone", "mobile", datetime.max.replace(tzinfo=timezone.utc))
            response = await search_multimedia(
                MultimediaSearchRequest(query_text="cup", session_id="owned-session"),
                owner,
            )
            assert response.results[0].frame_id == "12"
            assert not hasattr(response.results[0], "image_path")

            other = PairedClient("device-b", "other", "mobile", datetime.max.replace(tzinfo=timezone.utc))
            with pytest.raises(Exception) as error:
                await search_multimedia(
                    MultimediaSearchRequest(query_text="cup", session_id="owned-session"),
                    other,
                )
            assert getattr(error.value, "status_code", None) == 403
        finally:
            multimedia_runtime.coordinator = original_coordinator
            multimedia_runtime.embedding_indexer = original_indexer
            sessions.pop("owned-session", None)

    asyncio.run(scenario())
