from __future__ import annotations

import contextvars
import logging
import secrets
from collections import OrderedDict, deque
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from threading import RLock
from typing import Iterator, cast

from app.conversation.models import ConversationEvent, ConversationExchange, ConversationStatus

logger = logging.getLogger("walklin.conversation")

MAX_EVENTS_PER_LINK = 200
MAX_SESSION_LINK_BUFFERS = 1024
MAX_CLOSED_SESSIONS = 512


@dataclass(frozen=True)
class _Exchange:
    exchange_id: str
    session_id: str
    recipient_link_ids: tuple[str, ...]


class ConversationManager:
    """Bounded, transient conversation buffers partitioned by dashboard link.

    The manager never persists text and never performs inference.  Every
    operation is lock-protected so polling, inference completion and consent
    changes cannot expose an event to the wrong link.
    """

    def __init__(self) -> None:
        self._lock = RLock()
        self._next_event_id = 0
        self._permissions: dict[tuple[str, str], bool] = {}
        self._chat_permissions: OrderedDict[tuple[str, str], bool] = OrderedDict()
        self._events: OrderedDict[tuple[str, str], deque[ConversationEvent]] = OrderedDict()
        self._closed_sessions: OrderedDict[str, None] = OrderedDict()
        self._suppressed: contextvars.ContextVar[bool] = contextvars.ContextVar(
            "walklin_conversation_capture_suppressed", default=False
        )

    def reset(self) -> None:
        with self._lock:
            self._next_event_id = 0
            self._permissions.clear()
            self._chat_permissions.clear()
            self._events.clear()
            self._closed_sessions.clear()

    def session_started(self, session_id: str) -> None:
        with self._lock:
            self._closed_sessions.pop(session_id, None)
            keys = {key for key in self._permissions if key[0] == session_id}
            keys.update(key for key in self._chat_permissions if key[0] == session_id)
            for key in keys:
                self._permissions.pop(key, None)
                self._chat_permissions.pop(key, None)
                self._events.pop(key, None)

    def session_ended(self, session_id: str) -> None:
        with self._lock:
            self._closed_sessions[session_id] = None
            self._closed_sessions.move_to_end(session_id)
            while len(self._closed_sessions) > MAX_CLOSED_SESSIONS:
                self._closed_sessions.popitem(last=False)
            keys = {key for key in self._permissions if key[0] == session_id}
            keys.update(key for key in self._chat_permissions if key[0] == session_id)
            for key in keys:
                self._permissions.pop(key, None)
                self._chat_permissions.pop(key, None)
                self._events.pop(key, None)

    def revoke_link(self, link_id: str) -> None:
        with self._lock:
            keys = {key for key in self._permissions if key[1] == link_id}
            keys.update(key for key in self._chat_permissions if key[1] == link_id)
            for key in keys:
                self._permissions.pop(key, None)
                self._chat_permissions.pop(key, None)
                self._events.pop(key, None)

    def set_sharing(self, session_id: str, link_id: str, enabled: bool) -> None:
        with self._lock:
            key = (session_id, link_id)
            if session_id in self._closed_sessions or not enabled:
                self._permissions.pop(key, None)
                self._events.pop(key, None)
                return
            self._permissions[key] = True
            self._events.setdefault(key, deque())
            self._events.move_to_end(key)
            self._trim_buffers_locked()

    def sharing_enabled(self, session_id: str, link_id: str) -> bool:
        with self._lock:
            return self._permissions.get((session_id, link_id), False)

    def sharing_states(self, session_id: str, link_ids: list[str]) -> dict[str, bool]:
        with self._lock:
            return {
                link_id: self._permissions.get((session_id, link_id), False)
                for link_id in link_ids
            }

    def set_chat_permission(self, session_id: str, link_id: str, enabled: bool) -> None:
        with self._lock:
            key = (session_id, link_id)
            if session_id in self._closed_sessions or not enabled:
                self._chat_permissions.pop(key, None)
                return
            self._chat_permissions[key] = True
            self._chat_permissions.move_to_end(key)
            while len(self._chat_permissions) > MAX_SESSION_LINK_BUFFERS:
                self._chat_permissions.popitem(last=False)

    def chat_enabled(self, session_id: str, link_id: str) -> bool:
        with self._lock:
            return self._chat_permissions.get((session_id, link_id), False)

    def chat_states(self, session_id: str, link_ids: list[str]) -> dict[str, bool]:
        with self._lock:
            return {
                link_id: self._chat_permissions.get((session_id, link_id), False)
                for link_id in link_ids
            }

    @contextmanager
    def suppress_capture(self) -> Iterator[None]:
        token = self._suppressed.set(True)
        try:
            yield
        finally:
            self._suppressed.reset(token)

    def begin_exchange(
        self, session_id: str, question: str, *, exchange_id: str | None = None
    ) -> ConversationExchange:
        exchange_id = exchange_id or f"ex_{secrets.token_urlsafe(18)}"
        with self._lock:
            if self._suppressed.get() or session_id in self._closed_sessions:
                return ConversationExchange(exchange_id=exchange_id, session_id=session_id)
            recipients = tuple(
                link_id
                for (item_session, link_id), enabled in self._permissions.items()
                if item_session == session_id and enabled
            )
            for link_id in recipients:
                self._append_locked(
                    (session_id, link_id),
                    ConversationEvent(
                        event_id=self._next_id_locked(),
                        exchange_id=exchange_id,
                        session_id=session_id,
                        role="user",
                        text=question,
                        timestamp=datetime.now(timezone.utc),
                        status="submitted",
                    ),
                )
            return ConversationExchange(
                exchange_id=exchange_id,
                session_id=session_id,
                recipient_link_ids=recipients,
            )

    def complete_exchange(
        self,
        exchange: ConversationExchange,
        *,
        text: str,
        request_id: str | None,
        provider: str | None,
        capability: str | None,
        uncertainty: str | None,
        processing_ms: float | None,
        cloud_used: bool | None,
    ) -> None:
        self._append_assistant(
            exchange,
            text=text,
            request_id=request_id,
            provider=provider,
            capability=capability,
            uncertainty=uncertainty,
            processing_ms=processing_ms,
            cloud_used=cloud_used,
            status="completed",
        )

    def fail_exchange(self, exchange: ConversationExchange, text: str) -> None:
        self._append_assistant(
            exchange,
            text=text,
            request_id=None,
            provider=None,
            capability=None,
            uncertainty="error",
            processing_ms=None,
            cloud_used=False,
            status="failed",
        )

    def poll(
        self, session_id: str, link_id: str, after: int | None, limit: int
    ) -> tuple[list[ConversationEvent], int | None, bool]:
        with self._lock:
            events = self._events.get((session_id, link_id), deque())
            selected = [event for event in events if after is None or event.event_id > after]
            page = selected[:limit]
            next_cursor = page[-1].event_id if page else after
            return page, next_cursor, len(selected) > len(page)

    def _append_assistant(
        self,
        exchange: ConversationExchange,
        *,
        text: str,
        request_id: str | None,
        provider: str | None,
        capability: str | None,
        uncertainty: str | None,
        processing_ms: float | None,
        cloud_used: bool | None,
        status: str,
    ) -> None:
        bounded_text = str(text).strip()
        if len(bounded_text) > 4000:
            bounded_text = bounded_text[:3997] + "..."
        if not bounded_text:
            return
        with self._lock:
            if self._suppressed.get() or exchange.session_id in self._closed_sessions:
                return
            for link_id in exchange.recipient_link_ids:
                if not self._permissions.get((exchange.session_id, link_id), False):
                    continue
                self._append_locked(
                    (exchange.session_id, link_id),
                    ConversationEvent(
                        event_id=self._next_id_locked(),
                        exchange_id=exchange.exchange_id,
                        session_id=exchange.session_id,
                        role="assistant",
                        text=bounded_text,
                        timestamp=datetime.now(timezone.utc),
                        provider=provider,
                        capability=capability,
                        uncertainty=uncertainty,
                        processing_ms=processing_ms,
                        cloud_used=cloud_used,
                        request_id=request_id,
                        status=cast(ConversationStatus, status),
                    ),
                )

    def _next_id_locked(self) -> int:
        self._next_event_id += 1
        return self._next_event_id

    def _append_locked(self, key: tuple[str, str], event: ConversationEvent) -> None:
        events = self._events.setdefault(key, deque())
        events.append(event)
        while len(events) > MAX_EVENTS_PER_LINK:
            events.popleft()
        self._events.move_to_end(key)
        self._trim_buffers_locked()

    def _trim_buffers_locked(self) -> None:
        while len(self._events) > MAX_SESSION_LINK_BUFFERS:
            key, _ = self._events.popitem(last=False)
            self._permissions.pop(key, None)
            self._chat_permissions.pop(key, None)


conversation_manager = ConversationManager()
