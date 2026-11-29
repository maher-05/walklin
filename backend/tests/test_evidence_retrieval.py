from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from pathlib import Path
import sys

import pytest

from app.api.multimedia import MultimediaSearchRequest, search_multimedia
from app.api.sessions import SessionResponse, SessionStatus, sessions
from app.core.auth import PairedClient
from app.core.dashboard_links import dashboard_link_service
from app.multimedia.runtime import multimedia_runtime

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "multimedia"))
from database.multimedia_retrieval import normalize_query_terms  # noqa: E402


class FakeIndexer:
    async def text_embedding(self, query: str) -> list[float]:
        return [0.0] * 512


class FakeRepository:
    def __init__(self, rows: list[dict[str, object]]) -> None:
        self.rows = rows

    def search_multimedia_frames(self, *args, **kwargs):
        return self.rows


class FakeCoordinator:
    def __init__(self, rows: list[dict[str, object]]) -> None:
        self.repository = FakeRepository(rows)


def row(
    frame_id: str,
    *,
    session_id: str = "session-1",
    object_labels: list[str] | None = None,
    ocr_texts: list[str] | None = None,
    object_match: bool = False,
    ocr_match: bool = False,
    semantic_similarity: float = 0.91,
) -> dict[str, object]:
    return {
        "frame_id": frame_id,
        "session_id": session_id,
        "captured_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
        "semantic_similarity": semantic_similarity,
        "ocr_texts": ocr_texts or [],
        "object_labels": object_labels or [],
        "ocr_match": ocr_match,
        "object_match": object_match,
        "combined_score": semantic_similarity,
    }


def run_search(monkeypatch: pytest.MonkeyPatch, rows: list[dict[str, object]], query: str):
    original_coordinator = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    sessions["session-1"] = SessionResponse(
        session_id="session-1",
        device_id="device-a",
        language="en",
        source_type="phone",
        status=SessionStatus.ENDED,
        started_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    multimedia_runtime.coordinator = FakeCoordinator(rows)
    multimedia_runtime.embedding_indexer = FakeIndexer()
    owner = PairedClient("device-a", "phone", "mobile", datetime.max.replace(tzinfo=timezone.utc))

    async def scenario():
        return await search_multimedia(
            MultimediaSearchRequest(query_text=query, session_id="session-1"), owner
        )

    try:
        return asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original_coordinator
        multimedia_runtime.embedding_indexer = original_indexer
        sessions.pop("session-1", None)


def test_yolo_evidence_confirms_laptop(monkeypatch: pytest.MonkeyPatch) -> None:
    response = run_search(monkeypatch, [row("laptop", object_labels=["laptop"], object_match=True)], "Where did I see my laptop?")
    assert response.status == "confirmed"
    assert response.results[0].verified is True
    assert response.results[0].supporting_object_labels == ["laptop"]


def test_semantic_backpack_neighbor_is_uncertain_not_absence(monkeypatch: pytest.MonkeyPatch) -> None:
    response = run_search(monkeypatch, [row("neighbor", object_labels=["laptop"])], "Find the backpack I saw")
    assert response.status == "uncertain"
    assert response.results[0].verified is False
    assert "couldn't find reliable evidence" not in response.explanation
    assert "insufficient" in response.explanation


def test_ocr_evidence_confirms_text_query(monkeypatch: pytest.MonkeyPatch) -> None:
    response = run_search(monkeypatch, [row("notebook", ocr_texts=["blue notebook"], ocr_match=True)], "Where was the blue notebook?")
    assert response.status == "confirmed"
    assert response.results[0].supporting_ocr_texts == ["blue notebook"]


def test_no_candidates_is_no_evidence(monkeypatch: pytest.MonkeyPatch) -> None:
    response = run_search(monkeypatch, [], "Did you see a coffee cup?")
    assert response.status == "no_evidence"
    assert response.results == []
    assert "couldn't find reliable evidence" in response.explanation


def test_weak_or_contradictory_evidence_remains_uncertain(monkeypatch: pytest.MonkeyPatch) -> None:
    response = run_search(monkeypatch, [row("contradictory", object_labels=["book"], semantic_similarity=0.99)], "Did you see a coffee cup?")
    assert response.status == "uncertain"
    assert response.results[0].verified is False


def test_cross_session_rows_are_filtered_and_old_fields_remain(monkeypatch: pytest.MonkeyPatch) -> None:
    response = run_search(
        monkeypatch,
        [row("other", session_id="other-session", object_labels=["laptop"], object_match=True), row("owned", object_labels=["laptop"], object_match=True)],
        "laptop",
    )
    assert [item.frame_id for item in response.results] == ["owned"]
    assert response.results[0].combined_score == 0.91
    assert response.results[0].object_match is True


def test_dashboard_authorization_remains_required(monkeypatch: pytest.MonkeyPatch) -> None:
    original_coordinator = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    sessions["session-1"] = SessionResponse(
        session_id="session-1", device_id="device-a", language="en", source_type="phone",
        status=SessionStatus.ENDED, started_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    multimedia_runtime.coordinator = FakeCoordinator([row("owned", object_labels=["laptop"], object_match=True)])
    multimedia_runtime.embedding_indexer = FakeIndexer()
    other = PairedClient("device-b", "other", "dashboard", datetime.max.replace(tzinfo=timezone.utc))

    async def scenario():
        with pytest.raises(Exception) as error:
            await search_multimedia(MultimediaSearchRequest(query_text="laptop", session_id="session-1"), other)
        return getattr(error.value, "status_code", None)

    try:
        assert asyncio.run(scenario()) in {403, 404}
    finally:
        multimedia_runtime.coordinator = original_coordinator
        multimedia_runtime.embedding_indexer = original_indexer
        sessions.pop("session-1", None)
        dashboard_link_service.reset()


def test_query_normalization_removes_question_boilerplate() -> None:
    assert normalize_query_terms("Where did I see my coffee cup?") == {"coffee", "cup"}
    assert normalize_query_terms("Where did I see my keys?") == {"key", "keys"}
    assert normalize_query_terms("What objects can you see?") == set()
    assert normalize_query_terms("Qu'est-ce que j'ai vu avant ?") == set()
    assert normalize_query_terms("Où ai-je vu mon ordinateur portable ?") == {"laptop"}
