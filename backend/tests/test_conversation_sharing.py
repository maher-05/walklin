from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.api import ask, conversation, questions, visual_questions
from app.conversation.manager import conversation_manager
from app.conversation.manager import MAX_SESSION_LINK_BUFFERS
from app.conversation.models import ConversationEvent
from app.core.dashboard_links import dashboard_link_service
from tests.conftest import pair_client


def _session(client: TestClient, headers: dict[str, str], device_id: str) -> str:
    response = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={"device_id": device_id, "language": "en", "source_type": "phone"},
    )
    assert response.status_code == 201
    return response.json()["session_id"]


def _linked(client: TestClient):
    mobile, mobile_id = pair_client(client, "mobile", "phone")
    dashboard, dashboard_id = pair_client(client, "dashboard", "dashboard")
    session_id = _session(client, mobile, mobile_id)
    requested = client.post("/api/v1/dashboard/link-requests", headers=dashboard)
    code = requested.json()["approval_code"]
    assert client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=mobile,
        json={"approval_code": code},
    ).status_code == 200
    link = client.post(
        "/api/v1/mobile/dashboard-links/approve",
        headers=mobile,
        json={"approval_code": code},
    )
    assert link.status_code == 201
    return mobile, dashboard, dashboard_id, session_id, link.json()["link_id"]


def _question_result(session_id: str, answer: str = "A laptop"):
    return SimpleNamespace(
        request_id="request-1",
        session_id=session_id,
        source_frame_captured_at=datetime.now(timezone.utc),
        answer=answer,
        language="en",
        capability="object_detection",
        uncertainty="detections",
        detections=[{"label": "laptop", "confidence": 0.9}],
        ocr_text=None,
        processing_ms=12.5,
    )


def test_sharing_is_off_until_phone_enables_it_and_events_poll_once(client, monkeypatch):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    links = client.get(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing", headers=mobile
    )
    assert links.status_code == 200
    assert links.json()["links"][0]["enabled"] is False
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).status_code == 403
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=dashboard,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 403

    enabled = client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    )
    assert enabled.status_code == 200
    monkeypatch.setattr(
        ask,
        "answer_question",
        AsyncMock(return_value=_question_result(session_id)),
    )
    response = client.post(
        f"/api/v1/sessions/{session_id}/ask",
        headers=mobile,
        json={"question": "What objects do you see?", "cloud_consent": False},
    )
    assert response.status_code == 200

    page = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation",
        headers=dashboard,
    )
    assert page.status_code == 200
    assert page.headers["cache-control"] == "no-store"
    events = page.json()["events"]
    assert [event["role"] for event in events] == ["user", "assistant"]
    assert events[0]["text"] == "What objects do you see?"
    assert events[1]["text"] == "A laptop"
    assert events[0]["exchange_id"] == events[1]["exchange_id"]
    assert events[1]["provider"] == "local_yolo"
    assert events[0]["timestamp"].endswith("Z")
    assert events[1]["timestamp"].endswith("Z")
    assert events[1]["processing_ms"] == 12.5
    cursor = page.json()["next_cursor"]
    repeated = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation?after={cursor}",
        headers=dashboard,
    )
    assert repeated.status_code == 200
    assert repeated.json()["events"] == []


def test_dashboard_chat_requires_separate_phone_permission_and_publishes_one_exchange(client, monkeypatch):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    chat = client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask",
        headers=dashboard,
        json={"question": "What objects do you see?"},
    )
    assert chat.status_code == 403
    enabled = client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True, "interactive_enabled": True},
    )
    assert enabled.status_code == 200
    assert enabled.json()["interactive_enabled"] is True
    async def fake_dashboard_answer(*args, **kwargs):
        assert kwargs["authorized_link_id"] == link_id
        exchange = conversation_manager.begin_exchange(session_id, "What objects do you see?")
        result = _question_result(session_id, "I detect a laptop.")
        conversation_manager.complete_exchange(
            exchange,
            text=result.answer,
            request_id=result.request_id,
            provider="local_yolo",
            capability=result.capability,
            uncertainty=result.uncertainty,
            processing_ms=result.processing_ms,
            cloud_used=False,
        )
        return result

    monkeypatch.setattr(conversation, "_answer_question", fake_dashboard_answer)
    cloud_attempt = client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask",
        headers=dashboard,
        json={"question": "What objects do you see?", "cloud_consent": True},
    )
    assert cloud_attempt.status_code == 422
    chat = client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask",
        headers=dashboard,
        json={"question": "What objects do you see?"},
    )
    assert chat.status_code == 200
    assert chat.json()["answer"] == "I detect a laptop."
    events = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).json()["events"]
    assert [event["role"] for event in events] == ["user", "assistant"]
    assert events[0]["exchange_id"] == events[1]["exchange_id"]


def test_dashboard_chat_cannot_cross_phone_or_enable_itself(client):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    other_dashboard, _ = pair_client(client, "dashboard", "other-dashboard")
    assert client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask",
        headers=other_dashboard,
        json={"question": "Read the text."},
    ).status_code == 404
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=dashboard,
        json={"link_id": link_id, "enabled": True, "interactive_enabled": True},
    ).status_code == 403
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True, "interactive_enabled": True},
    ).status_code == 200
    assert client.delete(f"/api/v1/mobile/dashboard-links/{link_id}", headers=mobile).status_code == 204
    assert client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask",
        headers=dashboard,
        json={"question": "Read the text."},
    ).status_code == 404


@pytest.mark.parametrize(
    ("status", "exception"),
    [
        (502, HTTPException(502, "inference failed")),
        (504, HTTPException(504, "inference timed out")),
    ],
)
def test_dashboard_chat_preserves_safe_provider_failure_status(client, monkeypatch, status, exception):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True, "interactive_enabled": True},
    ).status_code == 200
    monkeypatch.setattr(conversation, "_answer_question", AsyncMock(side_effect=exception))
    response = client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask",
        headers=dashboard,
        json={"question": "Describe the current scene."},
    )
    assert response.status_code == status


def test_two_dashboards_have_independent_chat_permissions(client, monkeypatch):
    mobile, dashboard_a, _, session_id, link_a = _linked(client)
    dashboard_b, _ = pair_client(client, "dashboard", "dashboard-b")
    request = client.post("/api/v1/dashboard/link-requests", headers=dashboard_b)
    code = request.json()["approval_code"]
    assert client.post(
        "/api/v1/mobile/dashboard-links/preview", headers=mobile, json={"approval_code": code}
    ).status_code == 200
    link_b = client.post(
        "/api/v1/mobile/dashboard-links/approve", headers=mobile, json={"approval_code": code}
    ).json()["link_id"]
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_a, "enabled": True, "interactive_enabled": True},
    ).status_code == 200
    monkeypatch.setattr(conversation, "_answer_question", AsyncMock(return_value=_question_result(session_id)))
    assert client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask", headers=dashboard_a,
        json={"question": "What objects do you see?"},
    ).status_code == 200
    assert client.post(
        f"/api/v1/dashboard/sessions/{session_id}/ask", headers=dashboard_b,
        json={"question": "What objects do you see?"},
    ).status_code == 403
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_b, "enabled": True, "interactive_enabled": True},
    ).status_code == 200


def test_disabling_sharing_clears_events_and_does_not_backfill(client, monkeypatch):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    monkeypatch.setattr(ask, "answer_question", AsyncMock(return_value=_question_result(session_id)))
    assert client.post(
        f"/api/v1/sessions/{session_id}/ask",
        headers=mobile,
        json={"question": "First question"},
    ).status_code == 200
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": False},
    ).status_code == 200
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).status_code == 403
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    page = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    )
    assert page.status_code == 200
    assert page.json()["events"] == []


def test_unrelated_dashboard_cannot_read_or_enable_conversation(client):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    other_dashboard, _ = pair_client(client, "dashboard", "other-dashboard")
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=other_dashboard
    ).status_code == 404
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": "unknown", "enabled": True},
    ).status_code == 404
    assert dashboard


def test_wrong_mobile_cannot_change_sharing_for_another_phone(client):
    mobile, _, _, session_id, link_id = _linked(client)
    other_mobile, _ = pair_client(client, "mobile", "other-phone")
    response = client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=other_mobile,
        json={"link_id": link_id, "enabled": True},
    )
    assert response.status_code == 403
    assert client.get(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing", headers=mobile
    ).json()["links"][0]["enabled"] is False


def test_legacy_question_endpoint_publishes_once(client, monkeypatch):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    monkeypatch.setattr(
        questions,
        "_answer_question",
        AsyncMock(return_value=_question_result(session_id, "OCR result")),
    )
    response = client.post(
        f"/api/v1/sessions/{session_id}/questions",
        headers=mobile,
        json={"question": "Read the text"},
    )
    assert response.status_code == 200
    events = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).json()["events"]
    assert len(events) == 2
    assert events[0]["exchange_id"] == events[1]["exchange_id"]


def test_visual_endpoint_publishes_provider_metadata(client, monkeypatch):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    result = SimpleNamespace(
        request_id="visual-request",
        session_id=session_id,
        source_frame_captured_at=datetime.now(timezone.utc),
        answer="A chair",
        language="en",
        provider="gemini",
        model="gemini-test",
        processing_ms=23.0,
        limitation="Image-grounded answer only",
        cloud_used=True,
        uncertainty="model_answer",
        fallback_used=False,
        fallback_reason=None,
        detections=[],
        ocr_text=None,
    )
    monkeypatch.setattr(visual_questions, "_visual_question", AsyncMock(return_value=result))
    response = client.post(
        f"/api/v1/sessions/{session_id}/visual-questions",
        headers=mobile,
        json={"question": "Describe the scene", "cloud_consent": True},
    )
    assert response.status_code == 200
    event = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).json()["events"][1]
    assert event["provider"] == "gemini"
    assert event["cloud_used"] is True


def test_failure_event_is_safe_and_does_not_leak_exception(client, monkeypatch):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200

    async def fail(*args, **kwargs):
        raise HTTPException(503, "SECRET_PROVIDER_TOKEN and private traceback")

    monkeypatch.setattr(ask, "answer_question", fail)
    response = client.post(
        f"/api/v1/sessions/{session_id}/ask",
        headers=mobile,
        json={"question": "What is here?"},
    )
    assert response.status_code == 503
    events = client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).json()["events"]
    assert events[-1]["status"] == "failed"
    assert "SECRET" not in events[-1]["text"]
    assert "temporarily unavailable" in events[-1]["text"]


def test_publication_failure_does_not_break_phone_response(client, monkeypatch):
    mobile, _, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    monkeypatch.setattr(ask, "answer_question", AsyncMock(return_value=_question_result(session_id)))
    monkeypatch.setattr(
        ask.conversation_manager,
        "complete_exchange",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("internal")),
    )
    response = client.post(
        f"/api/v1/sessions/{session_id}/ask",
        headers=mobile,
        json={"question": "What objects do you see?"},
    )
    assert response.status_code == 200
    assert response.json()["answer"] == "A laptop"


def test_revocation_and_session_end_clear_access_immediately(client):
    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    assert client.delete(
        f"/api/v1/mobile/dashboard-links/{link_id}", headers=mobile
    ).status_code == 204
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).status_code == 404

    mobile, dashboard, _, session_id, link_id = _linked(client)
    assert client.put(
        f"/api/v1/mobile/sessions/{session_id}/conversation-sharing",
        headers=mobile,
        json={"link_id": link_id, "enabled": True},
    ).status_code == 200
    assert client.post(
        f"/api/v1/sessions/{session_id}/end", headers=mobile
    ).status_code == 200
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation", headers=dashboard
    ).status_code == 409


def test_conversation_manager_bounds_events_and_rejects_late_completion():
    conversation_manager.reset()
    conversation_manager.session_started("late")
    conversation_manager.set_sharing("late", "link", True)
    exchange = conversation_manager.begin_exchange("late", "question")
    assert exchange.recipient_link_ids == ("link",)
    conversation_manager.session_ended("late")
    conversation_manager.complete_exchange(
        exchange,
        text="late answer",
        request_id="r",
        provider="local_yolo",
        capability="object_detection",
        uncertainty="detections",
        processing_ms=1,
        cloud_used=False,
    )
    assert conversation_manager.poll("late", "link", None, 10)[0] == []

    conversation_manager.session_started("bounded")
    conversation_manager.set_sharing("bounded", "link", True)
    for index in range(250):
        conversation_manager.begin_exchange("bounded", f"question-{index}")
    events = conversation_manager.poll("bounded", "link", None, 1000)[0]
    assert len(events) == 200
    assert events[0].text == "question-50"
    conversation_manager.reset()


def test_chat_permission_registry_is_bounded_even_without_live_event_buffers():
    conversation_manager.reset()
    for index in range(MAX_SESSION_LINK_BUFFERS + 10):
        conversation_manager.set_chat_permission(f"chat-{index}", "link", True)
    assert conversation_manager.chat_enabled("chat-0", "link") is False
    assert conversation_manager.chat_enabled(f"chat-{MAX_SESSION_LINK_BUFFERS + 9}", "link") is True
    conversation_manager.reset()


def test_overlapping_exchanges_are_ordered_and_buffers_are_bounded():
    conversation_manager.reset()
    conversation_manager.session_started("ordered")
    conversation_manager.set_sharing("ordered", "link", True)
    first = conversation_manager.begin_exchange("ordered", "first")
    second = conversation_manager.begin_exchange("ordered", "second")
    conversation_manager.complete_exchange(
        second,
        text="second answer",
        request_id="r2",
        provider="local_yolo",
        capability="object_detection",
        uncertainty="detections",
        processing_ms=2,
        cloud_used=False,
    )
    conversation_manager.complete_exchange(
        first,
        text="first answer",
        request_id="r1",
        provider="local_ocr",
        capability="ocr",
        uncertainty="text_found",
        processing_ms=1,
        cloud_used=False,
    )
    events = conversation_manager.poll("ordered", "link", None, 100)[0]
    assert [event.text for event in events] == [
        "first", "second", "second answer", "first answer"
    ]
    for index in range(150):
        conversation_manager.begin_exchange("ordered", f"q-{index}")
    assert len(conversation_manager.poll("ordered", "link", None, 1000)[0]) <= 200
    conversation_manager.reset()


def test_events_are_isolated_per_dashboard_link():
    conversation_manager.reset()
    conversation_manager.session_started("isolated")
    conversation_manager.set_sharing("isolated", "dashboard-a", True)
    exchange = conversation_manager.begin_exchange("isolated", "private question")
    conversation_manager.set_sharing("isolated", "dashboard-b", True)
    conversation_manager.complete_exchange(
        exchange,
        text="private answer",
        request_id="request",
        provider="local_yolo",
        capability="object_detection",
        uncertainty="detections",
        processing_ms=1,
        cloud_used=False,
    )
    assert [event.text for event in conversation_manager.poll("isolated", "dashboard-a", None, 10)[0]] == [
        "private question",
        "private answer",
    ]
    assert conversation_manager.poll("isolated", "dashboard-b", None, 10)[0] == []
    conversation_manager.reset()


def test_invalid_poll_bounds_are_rejected(client):
    _, dashboard, _, session_id, _ = _linked(client)
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation?after=-1",
        headers=dashboard,
    ).status_code == 422
    assert client.get(
        f"/api/v1/dashboard/sessions/{session_id}/conversation?limit=101",
        headers=dashboard,
    ).status_code == 422
