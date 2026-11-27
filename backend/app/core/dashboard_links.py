"""In-memory, explicit authorization links between phones and dashboards."""

from __future__ import annotations

import hashlib
import secrets
from collections import OrderedDict, defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from threading import RLock
from typing import Literal, TypeAlias

from app.core.auth import PairedClient


REQUEST_TTL = timedelta(minutes=3)
TERMINAL_REQUEST_TTL = timedelta(minutes=15)
MAX_REQUESTS = 512
MAX_LINKS = 512
MAX_REQUESTS_PER_DASHBOARD = 5
REQUEST_WINDOW = timedelta(minutes=10)
MAX_INVALID_ATTEMPTS_PER_REQUEST = 5
MAX_INVALID_ATTEMPTS_PER_MOBILE = 8
INVALID_WINDOW = timedelta(minutes=3)

LinkRequestState: TypeAlias = Literal["pending", "approved", "expired", "cancelled"]


class LinkDomainError(Exception):
    def __init__(self, code: str, message: str, status_code: int) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(message)


@dataclass(frozen=True)
class DashboardLink:
    link_id: str
    mobile_device_id: str
    mobile_name: str
    dashboard_device_id: str
    dashboard_name: str
    approved_at: datetime


@dataclass
class LinkRequest:
    request_id: str
    code_hash: str
    dashboard_device_id: str
    dashboard_name: str
    created_at: datetime
    expires_at: datetime
    status: LinkRequestState = "pending"
    link_id: str | None = None
    previewed_mobile_id: str | None = None
    failed_attempts: int = 0


class DashboardLinkService:
    """Small bounded in-memory authorization store for local development."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._requests: OrderedDict[str, LinkRequest] = OrderedDict()
        self._request_by_dashboard: dict[str, str] = {}
        self._request_by_code_hash: dict[str, str] = {}
        self._links: dict[str, DashboardLink] = {}
        self._link_by_pair: dict[tuple[str, str], str] = {}
        self._mobile_links: defaultdict[str, set[str]] = defaultdict(set)
        self._dashboard_links: defaultdict[str, set[str]] = defaultdict(set)
        self._request_events: defaultdict[str, deque[datetime]] = defaultdict(deque)
        self._invalid_events: defaultdict[str, deque[datetime]] = defaultdict(deque)

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    @staticmethod
    def _hash_code(code: str) -> str:
        return hashlib.sha256(code.encode()).hexdigest()

    def reset(self) -> None:
        with self._lock:
            self._requests.clear()
            self._request_by_dashboard.clear()
            self._request_by_code_hash.clear()
            self._links.clear()
            self._link_by_pair.clear()
            self._mobile_links.clear()
            self._dashboard_links.clear()
            self._request_events.clear()
            self._invalid_events.clear()

    def create_request(self, dashboard: PairedClient) -> tuple[LinkRequest, str]:
        self._require_role(dashboard, "dashboard")
        with self._lock:
            now = self._now()
            self._cleanup_locked(now)
            events = self._recent_events_locked(
                self._request_events[dashboard.device_id], now, REQUEST_WINDOW
            )
            if len(events) >= MAX_REQUESTS_PER_DASHBOARD:
                raise LinkDomainError(
                    "link_request_rate_limited",
                    "Too many link requests. Try again later.",
                    429,
                )
            previous_id = self._request_by_dashboard.pop(dashboard.device_id, None)
            if previous_id is not None:
                previous = self._requests.get(previous_id)
                if previous is not None and previous.status == "pending":
                    previous.status = "cancelled"
                    self._request_by_code_hash.pop(previous.code_hash, None)
            self._make_request_room_locked()
            code = self._new_unique_code_locked()
            request = LinkRequest(
                request_id=f"lr_{secrets.token_urlsafe(18)}",
                code_hash=self._hash_code(code),
                dashboard_device_id=dashboard.device_id,
                dashboard_name=dashboard.device_name,
                created_at=now,
                expires_at=now + REQUEST_TTL,
            )
            self._requests[request.request_id] = request
            self._request_by_dashboard[dashboard.device_id] = request.request_id
            self._request_by_code_hash[request.code_hash] = request.request_id
            events.append(now)
            return request, code

    def get_request(self, dashboard: PairedClient, request_id: str) -> LinkRequest:
        self._require_role(dashboard, "dashboard")
        with self._lock:
            self._cleanup_locked(self._now())
            request = self._requests.get(request_id)
            if request is None or request.dashboard_device_id != dashboard.device_id:
                raise LinkDomainError("link_request_not_found", "Link request not found.", 404)
            return request

    def preview(self, mobile: PairedClient, approval_code: str) -> LinkRequest:
        self._require_role(mobile, "mobile")
        with self._lock:
            now = self._now()
            self._cleanup_locked(now)
            request = self._pending_for_code_locked(mobile.device_id, approval_code, now)
            if request.previewed_mobile_id is None:
                request.previewed_mobile_id = mobile.device_id
            elif request.previewed_mobile_id != mobile.device_id:
                self._record_invalid_locked(mobile.device_id, request, now)
                self._invalid_code_error()
            return request

    def approve(self, mobile: PairedClient, approval_code: str) -> DashboardLink:
        self._require_role(mobile, "mobile")
        with self._lock:
            now = self._now()
            self._cleanup_locked(now)
            request = self._pending_for_code_locked(mobile.device_id, approval_code, now)
            if request.previewed_mobile_id != mobile.device_id:
                self._record_invalid_locked(mobile.device_id, request, now)
                self._invalid_code_error()
            if mobile.device_id == request.dashboard_device_id:
                raise LinkDomainError("invalid_link", "Invalid link request.", 400)
            pair = (mobile.device_id, request.dashboard_device_id)
            if pair in self._link_by_pair:
                self._consume_request_locked(request, "cancelled")
                raise LinkDomainError("active_link_exists", "An active link already exists.", 409)
            if len(self._links) >= MAX_LINKS:
                raise LinkDomainError(
                    "link_capacity_reached",
                    "Link capacity reached. Revoke an unused link first.",
                    503,
                )
            link = DashboardLink(
                link_id=f"link_{secrets.token_urlsafe(18)}",
                mobile_device_id=mobile.device_id,
                mobile_name=mobile.device_name,
                dashboard_device_id=request.dashboard_device_id,
                dashboard_name=request.dashboard_name,
                approved_at=now,
            )
            self._links[link.link_id] = link
            self._link_by_pair[pair] = link.link_id
            self._mobile_links[mobile.device_id].add(link.link_id)
            self._dashboard_links[link.dashboard_device_id].add(link.link_id)
            request.link_id = link.link_id
            self._consume_request_locked(request, "approved")
            return link

    def approve_without_code(
        self, mobile: PairedClient, dashboard: PairedClient
    ) -> DashboardLink:
        """Grant camera access only after the owning phone explicitly approves.

        Called only by the code-free dashboard request service, *not* by an
        anonymous HTTP route. All viewer authorization and revocation remain
        enforced by the existing link indexes.
        """
        self._require_role(mobile, "mobile")
        self._require_role(dashboard, "dashboard")
        with self._lock:
            now = self._now()
            pair = (mobile.device_id, dashboard.device_id)
            if pair in self._link_by_pair:
                raise LinkDomainError(
                    "active_link_exists", "Dashboard already approved.", 409
                )
            if len(self._links) >= MAX_LINKS:
                raise LinkDomainError(
                    "link_capacity_reached",
                    "Link capacity reached. Revoke an unused link first.",
                    503,
                )
            link = DashboardLink(
                link_id=f"link_{secrets.token_urlsafe(18)}",
                mobile_device_id=mobile.device_id,
                mobile_name=mobile.device_name,
                dashboard_device_id=dashboard.device_id,
                dashboard_name=dashboard.device_name,
                approved_at=now,
            )
            self._links[link.link_id] = link
            self._link_by_pair[pair] = link.link_id
            self._mobile_links[mobile.device_id].add(link.link_id)
            self._dashboard_links[dashboard.device_id].add(link.link_id)
            return link

    def list_for_mobile(self, mobile: PairedClient) -> list[DashboardLink]:
        self._require_role(mobile, "mobile")
        return self._list_links(mobile.device_id, self._mobile_links)

    def list_for_dashboard(self, dashboard: PairedClient) -> list[DashboardLink]:
        self._require_role(dashboard, "dashboard")
        return self._list_links(dashboard.device_id, self._dashboard_links)

    def revoke(self, mobile: PairedClient, link_id: str) -> DashboardLink:
        self._require_role(mobile, "mobile")
        with self._lock:
            link = self._links.get(link_id)
            if link is None or link.mobile_device_id != mobile.device_id:
                raise LinkDomainError("link_not_found", "Link not found.", 404)
            self._remove_link_locked(link)
            return link

    def authorized(self, dashboard: PairedClient, mobile_device_id: str) -> bool:
        if dashboard.client_type != "dashboard":
            return False
        with self._lock:
            return (mobile_device_id, dashboard.device_id) in self._link_by_pair

    def link_for(self, dashboard: PairedClient, mobile_device_id: str) -> DashboardLink | None:
        if dashboard.client_type != "dashboard":
            return None
        with self._lock:
            link_id = self._link_by_pair.get((mobile_device_id, dashboard.device_id))
            return self._links.get(link_id) if link_id is not None else None

    def _list_links(
        self, device_id: str, index: defaultdict[str, set[str]]
    ) -> list[DashboardLink]:
        with self._lock:
            links = [
                self._links[link_id]
                for link_id in index.get(device_id, set())
                if link_id in self._links
            ]
            return sorted(links, key=lambda link: (link.approved_at, link.link_id), reverse=True)

    def _pending_for_code_locked(
        self, mobile_device_id: str, approval_code: str, now: datetime
    ) -> LinkRequest:
        if not approval_code.isdigit() or len(approval_code) != 8:
            self._record_invalid_locked(mobile_device_id, None, now)
            self._invalid_code_error()
        request_id = self._request_by_code_hash.get(self._hash_code(approval_code))
        request = self._requests.get(request_id) if request_id is not None else None
        if request is None or request.status != "pending" or now >= request.expires_at:
            self._record_invalid_locked(mobile_device_id, request, now)
            self._invalid_code_error()
        return request

    def _record_invalid_locked(
        self, mobile_device_id: str, request: LinkRequest | None, now: datetime
    ) -> None:
        events = self._recent_events_locked(
            self._invalid_events[mobile_device_id], now, INVALID_WINDOW
        )
        if len(events) >= MAX_INVALID_ATTEMPTS_PER_MOBILE:
            raise LinkDomainError(
                "approval_rate_limited", "Too many invalid approval attempts. Try again later.", 429
            )
        if request is not None:
            request.failed_attempts += 1
            if request.failed_attempts > MAX_INVALID_ATTEMPTS_PER_REQUEST:
                self._consume_request_locked(request, "cancelled")
                raise LinkDomainError(
                    "approval_rate_limited", "Too many invalid approval attempts. Try again later.", 429
                )
        events.append(now)

    @staticmethod
    def _invalid_code_error() -> None:
        raise LinkDomainError(
            "invalid_or_expired_approval_code",
            "The approval code is invalid, expired, or has already been used.",
            400,
        )

    def _consume_request_locked(
        self, request: LinkRequest, status: LinkRequestState
    ) -> None:
        request.status = status
        self._request_by_code_hash.pop(request.code_hash, None)
        if self._request_by_dashboard.get(request.dashboard_device_id) == request.request_id:
            self._request_by_dashboard.pop(request.dashboard_device_id, None)

    def _cleanup_locked(self, now: datetime) -> None:
        for request in self._requests.values():
            if request.status == "pending" and now >= request.expires_at:
                self._consume_request_locked(request, "expired")
        for request_id, request in list(self._requests.items()):
            if request.status != "pending" and now - request.created_at >= TERMINAL_REQUEST_TTL:
                self._requests.pop(request_id, None)
        for device_id, events in list(self._request_events.items()):
            self._recent_events_locked(events, now, REQUEST_WINDOW)
            if not events:
                self._request_events.pop(device_id, None)
        for device_id, events in list(self._invalid_events.items()):
            self._recent_events_locked(events, now, INVALID_WINDOW)
            if not events:
                self._invalid_events.pop(device_id, None)

    def _make_request_room_locked(self) -> None:
        """Evict only terminal history; pending requests are never silently lost."""
        for request_id, request in list(self._requests.items()):
            if len(self._requests) < MAX_REQUESTS:
                return
            if request.status != "pending":
                self._requests.pop(request_id, None)
        if len(self._requests) >= MAX_REQUESTS:
            raise LinkDomainError("request_capacity_reached", "Link request capacity reached.", 503)

    def _new_unique_code_locked(self) -> str:
        while True:
            code = "".join(secrets.choice("0123456789") for _ in range(8))
            if self._hash_code(code) not in self._request_by_code_hash:
                return code

    @staticmethod
    def _recent_events_locked(events: deque[datetime], now: datetime, window: timedelta) -> deque[datetime]:
        while events and now - events[0] >= window:
            events.popleft()
        return events

    @staticmethod
    def _require_role(client: PairedClient, role: str) -> None:
        if client.client_type != role:
            raise LinkDomainError("wrong_client_role", "This operation is not allowed for this client.", 403)

    def _remove_link_locked(self, link: DashboardLink) -> None:
        self._links.pop(link.link_id, None)
        self._link_by_pair.pop((link.mobile_device_id, link.dashboard_device_id), None)
        self._mobile_links[link.mobile_device_id].discard(link.link_id)
        self._dashboard_links[link.dashboard_device_id].discard(link.link_id)
        if not self._mobile_links[link.mobile_device_id]:
            self._mobile_links.pop(link.mobile_device_id, None)
        if not self._dashboard_links[link.dashboard_device_id]:
            self._dashboard_links.pop(link.dashboard_device_id, None)


dashboard_link_service = DashboardLinkService()
