"""Code-free dashboard requests that require explicit mobile authorization.

No person-facing digits or PINs: the claim secret is a private proof held only
by the requesting browser. A phone can approve only requests targeting its
authenticated device id. Approval reuses existing dashboard-link authorization.
"""
from __future__ import annotations

import hashlib
import secrets
from collections import OrderedDict, defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from threading import RLock
from typing import Literal
from uuid import uuid4

from app.core.auth import PairedClient, pairing_service
from app.core.dashboard_links import (
    DashboardLink,
    LinkDomainError,
    dashboard_link_service,
)

REQUEST_TTL = timedelta(minutes=2)
HISTORY_TTL = timedelta(minutes=15)
WINDOW = timedelta(minutes=1)
MAX_PER_PEER = 4
MAX_PENDING_PER_PHONE = 8
MAX_REQUESTS = 128
State = Literal["pending", "approved", "rejected", "expired", "claimed", "cancelled"]


@dataclass
class DashboardAccessRequest:
    request_id: str
    secret_hash: bytes
    target_mobile_id: str
    requester_peer: str
    dashboard: PairedClient
    created_at: datetime
    expires_at: datetime
    status: State = "pending"
    link_id: str | None = None
    approved_at: datetime | None = None


class DashboardAccessService:
    """Short-lived trusted-LAN browser request queue, owned by backend lifespan."""

    def __init__(self) -> None:
        self._lock = RLock()
        self._requests: OrderedDict[str, DashboardAccessRequest] = OrderedDict()
        self._by_peer: defaultdict[str, deque[datetime]] = defaultdict(deque)

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    def reset(self) -> None:
        with self._lock:
            self._requests.clear()
            self._by_peer.clear()

    def _cleanup_locked(self, now: datetime) -> None:
        for req in self._requests.values():
            if req.status == "pending" and now >= req.expires_at:
                req.status = "expired"
            if (
                req.status == "approved" and req.approved_at is not None
                and now >= req.approved_at + timedelta(minutes=2)
            ):
                # An abandoned browser must not leave an unused active link.
                if req.link_id is not None:
                    owner = PairedClient(
                        device_id=req.target_mobile_id,
                        device_name="phone",
                        client_type="mobile",
                        expires_at=now,
                    )
                    try:
                        dashboard_link_service.revoke(owner, req.link_id)
                        from app.conversation.manager import conversation_manager
                        conversation_manager.revoke_link(req.link_id)
                    except LinkDomainError:
                        pass  # The user might already have revoked it.
                req.status = "expired"
        for key, req in list(self._requests.items()):
            if req.status != "pending" and now - req.created_at >= HISTORY_TTL:
                self._requests.pop(key, None)
        for peer, events in list(self._by_peer.items()):
            while events and now - events[0] >= WINDOW:
                events.popleft()
            if not events:
                self._by_peer.pop(peer, None)

    def create(
        self, *, peer: str, dashboard_name: str, mobile: PairedClient
    ) -> tuple[DashboardAccessRequest, str]:
        if mobile.client_type != "mobile":
            raise LinkDomainError("invalid_phone", "Target is not a phone.", 400)
        with self._lock:
            now = self._now()
            self._cleanup_locked(now)
            events = self._by_peer[peer]
            if len(events) >= MAX_PER_PEER:
                raise LinkDomainError("request_rate_limited", "Try again shortly.", 429)
            pending = sum(
                1 for req in self._requests.values()
                if req.target_mobile_id == mobile.device_id and req.status == "pending"
            )
            if pending >= MAX_PENDING_PER_PHONE:
                raise LinkDomainError("phone_request_limit", "Too many requests for this phone.", 429)
            if len(self._requests) >= MAX_REQUESTS:
                for key, req in list(self._requests.items()):
                    if req.status != "pending":
                        self._requests.pop(key)
                        break
                if len(self._requests) >= MAX_REQUESTS:
                    raise LinkDomainError("request_capacity_reached", "Too many pending connections.", 503)
            secret = secrets.token_urlsafe(32)
            req = DashboardAccessRequest(
                request_id=f"dar_{secrets.token_urlsafe(18)}",
                secret_hash=hashlib.sha256(secret.encode()).digest(),
                target_mobile_id=mobile.device_id,
                requester_peer=peer,
                dashboard=PairedClient(
                    device_id=f"dash_{uuid4().hex}",
                    device_name=dashboard_name,
                    client_type="dashboard",
                    expires_at=now + timedelta(hours=8),
                ),
                created_at=now,
                expires_at=now + REQUEST_TTL,
            )
            self._requests[req.request_id] = req
            events.append(now)
            return req, secret

    def incoming(self, mobile: PairedClient) -> list[DashboardAccessRequest]:
        if mobile.client_type != "mobile":
            raise LinkDomainError("wrong_client_role", "Mobile authorization required.", 403)
        with self._lock:
            self._cleanup_locked(self._now())
            return [
                req for req in self._requests.values()
                if req.target_mobile_id == mobile.device_id and req.status == "pending"
            ]

    def _target_pending_locked(self, mobile: PairedClient, request_id: str) -> DashboardAccessRequest:
        if mobile.client_type != "mobile":
            raise LinkDomainError("wrong_client_role", "Mobile authorization required.", 403)
        self._cleanup_locked(self._now())
        req = self._requests.get(request_id)
        if req is None or req.target_mobile_id != mobile.device_id:
            raise LinkDomainError("request_not_found", "Request not found.", 404)
        if req.status != "pending":
            raise LinkDomainError("request_not_pending", "This request is no longer pending.", 409)
        return req

    def require_pending(self, mobile: PairedClient, request_id: str) -> DashboardAccessRequest:
        """Phone-authenticated, session-independent request validation.

        Also used before and after voice transcription so a slow recording
        cannot act on a request belonging to another phone or already ended.
        """
        with self._lock:
            return self._target_pending_locked(mobile, request_id)

    def approve(self, mobile: PairedClient, request_id: str) -> DashboardLink:
        with self._lock:
            req = self._target_pending_locked(mobile, request_id)
            link = dashboard_link_service.approve_without_code(mobile, req.dashboard)
            req.link_id = link.link_id
            req.approved_at = self._now()
            req.status = "approved"
            return link

    def reject(self, mobile: PairedClient, request_id: str) -> None:
        with self._lock:
            req = self._target_pending_locked(mobile, request_id)
            req.status = "rejected"

    def _owned_locked(self, request_id: str, claim_secret: str, peer: str) -> DashboardAccessRequest:
        self._cleanup_locked(self._now())
        req = self._requests.get(request_id)
        if req is None:
            raise LinkDomainError("request_not_found", "Request not found or expired.", 404)
        if req.requester_peer != peer or not secrets.compare_digest(
            req.secret_hash, hashlib.sha256(claim_secret.encode()).digest()
        ):
            raise LinkDomainError("request_forbidden", "Invalid request credential.", 403)
        return req

    def claim(
        self, request_id: str, claim_secret: str, peer: str
    ) -> tuple[State, str | None, PairedClient | None, str | None]:
        with self._lock:
            req = self._owned_locked(request_id, claim_secret, peer)
            if req.status != "approved":
                if req.status == "claimed":
                    raise LinkDomainError("request_already_claimed", "Request already claimed.", 409)
                return req.status, None, None, None
            # If the phone revoked approval while the browser was waiting,
            # do not issue a usable credential.
            if dashboard_link_service.link_for(req.dashboard, req.target_mobile_id) is None:
                req.status = "rejected"
                return "rejected", None, None, None
            token, issued = pairing_service.issue_approved_dashboard_token(req.dashboard)
            req.status = "claimed"
            return "approved", token, issued, req.link_id

    def cancel(self, request_id: str, claim_secret: str, peer: str) -> None:
        with self._lock:
            req = self._owned_locked(request_id, claim_secret, peer)
            if req.status != "pending":
                raise LinkDomainError("request_not_pending", "Request is no longer pending.", 409)
            req.status = "cancelled"


dashboard_access_service = DashboardAccessService()
