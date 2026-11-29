"""Conservative voice decisions for a *pending* phone-owned dashboard request.

Speech recognition is not speaker authentication. The authenticated phone
must deliberately start a recording for a visible pending request, and
approval requires TWO separate high-evidence explicit command recordings.
Never interpret a generic "yes", ambient speech or missing quality metrics
as camera authorization.
"""
from __future__ import annotations

import math
import re
import secrets
import unicodedata
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from threading import RLock
from typing import Literal

from app.core.auth import PairedClient
from app.core.dashboard_access import dashboard_access_service
from app.core.dashboard_links import DashboardLink, LinkDomainError

VoiceAction = Literal["approve", "reject"]
VoiceStatus = Literal["awaiting_confirmation", "uncertain", "approved", "rejected"]
CONFIRM_TTL = timedelta(seconds=60)
ATTEMPT_WINDOW = timedelta(minutes=1)
MAX_ATTEMPTS_PER_PHONE = 6

# Exact commands only, with optional polite prefix. Generic yes/no, arbitrary
# free-form speech, negations and mixed approval/rejection never authorize.
_EN_APPROVE = re.compile(
    r"^(?:(?:hey )?walklin )?(?:please )?(?:i )?"
    r"(?:approve|accept|authorize|allow) (?:this |the )?"
    r"(?:dashboard(?: access| connection| request)?|connection request|access request|request)"
    r"(?: please)?$"
)
_EN_REJECT = re.compile(
    r"^(?:(?:hey )?walklin )?(?:please )?(?:i )?"
    r"(?:reject|deny|decline|refuse) (?:this |the )?"
    r"(?:dashboard(?: access| connection| request)?|connection request|access request|request)"
    r"(?: please)?$"
)
_FR_APPROVE = re.compile(
    r"^(?:(?:hey )?walklin )?(?:s il te plait |s il vous plait )?"
    r"(?:(?:j |je )?(?:accepte|autorise|approuve|valide)) "
    r"(?:cette |la |le )?"
    r"(?:demande(?: de connexion| d acces)?|connexion|acces(?: au tableau de bord)?)$"
)
_FR_REJECT = re.compile(
    r"^(?:(?:hey )?walklin )?(?:s il te plait |s il vous plait )?"
    r"(?:(?:je |j )?(?:refuse|rejette|re(j|g)ette)) "
    r"(?:cette |la |le )?"
    r"(?:demande(?: de connexion| d acces)?|connexion|acces(?: au tableau de bord)?)$"
)
_EN_CONFIRM_APPROVE = re.compile(
    r"^(?:(?:hey )?walklin )?(?:please )?(?:i )?confirm "
    r"(?:the |this )?(?:dashboard )?(?:approval|access approval|connection approval)"
    r"(?: please)?$"
)
_EN_CONFIRM_REJECT = re.compile(
    r"^(?:(?:hey )?walklin )?(?:please )?(?:i )?confirm "
    r"(?:the |this )?(?:dashboard )?(?:rejection|denial|access rejection)"
    r"(?: please)?$"
)
_FR_CONFIRM_APPROVE = re.compile(
    r"^(?:(?:hey )?walklin )?(?:je )?confirme "
    r"(?:l |la |cette )?(?:autorisation|approbation|acceptation)(?: de connexion)?$"
)
_FR_CONFIRM_REJECT = re.compile(
    r"^(?:(?:hey )?walklin )?(?:je )?confirme "
    r"(?:le |la |ce |cette )?(?:refus|rejet)(?: de connexion)?$"
)


def normalize_spoken(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", text.casefold().replace("’", "'"))
    ascii_text = "".join(char for char in normalized if not unicodedata.combining(char))
    return " ".join(re.sub(r"[^\w\s]", " ", ascii_text).split())


def classify(text: str, *, stage: Literal["intent", "confirmation"], language: str) -> VoiceAction | None:
    normalized = normalize_spoken(text)
    if not normalized or language not in {"en", "fr"}:
        return None
    if stage == "intent":
        approve = _EN_APPROVE if language == "en" else _FR_APPROVE
        reject = _EN_REJECT if language == "en" else _FR_REJECT
    else:
        approve = _EN_CONFIRM_APPROVE if language == "en" else _FR_CONFIRM_APPROVE
        reject = _EN_CONFIRM_REJECT if language == "en" else _FR_CONFIRM_REJECT
    a, r = approve.fullmatch(normalized), reject.fullmatch(normalized)
    return "approve" if a and not r else "reject" if r and not a else None


def evidence_rejection_reason(
    result: dict, expected_language: str, confidence_floor: float = -0.45,
) -> str | None:
    """Conservative heuristics, NOT a calibrated accuracy or identity score.

    Older workers without segment evidence fail closed. Quality thresholds
    deliberately favor rejecting valid speech over accidental authorization.
    """
    if result.get("status") != "text_found" or not str(result.get("text", "")).strip():
        return "empty_transcription"
    if result.get("language") != expected_language:
        return "language_mismatch"
    metrics = result.get("recognition_evidence")
    if not isinstance(metrics, dict):
        return "missing_quality_metadata"
    if any(name not in metrics for name in (
        "segment_count", "min_avg_logprob", "max_no_speech_prob",
        "max_compression_ratio", "duration_seconds",
    )):
        return "missing_quality_metadata"
    try:
        segments = metrics["segment_count"]
        logprob = float(metrics["min_avg_logprob"])
        silence = float(metrics["max_no_speech_prob"])
        compression = float(metrics["max_compression_ratio"])
        duration = float(metrics["duration_seconds"])
        if not all(math.isfinite(value) for value in (logprob, silence, compression, duration)):
            return "invalid_quality_metadata"
        if duration < 0.4:
            return "insufficient_audio_duration"
        if type(segments) is not int or not 1 <= segments <= 2:
            return "confidence_or_speech_quality_rejected"
        if logprob < confidence_floor or not 0 <= silence <= 0.25 or not 0 < compression <= 2.2 or duration > 12.0:
            return "confidence_or_speech_quality_rejected"
        return None
    except (KeyError, TypeError, ValueError, OverflowError):
        return "invalid_quality_metadata"


def sufficient_evidence(result: dict, expected_language: str, confidence_floor: float = -0.45) -> bool:
    """Compatibility predicate for the conservative evidence policy."""
    return evidence_rejection_reason(result, expected_language, confidence_floor) is None


@dataclass(frozen=True)
class Confirmation:
    request_id: str
    device_id: str
    action: VoiceAction
    language: str
    first_audio_digest: str
    confirmation_id: str
    expires_at: datetime


class DashboardVoiceService:
    def __init__(self) -> None:
        self._lock = RLock()
        self._pending: dict[tuple[str, str], Confirmation] = {}
        self._attempts: defaultdict[str, deque[datetime]] = defaultdict(deque)

    @staticmethod
    def _now() -> datetime:
        return datetime.now(timezone.utc)

    def reset(self) -> None:
        with self._lock:
            self._pending.clear()
            self._attempts.clear()

    def start_attempt(self, mobile: PairedClient, request_id: str) -> None:
        """Validate phone ownership before calling slow STT; bound abuse."""
        dashboard_access_service.require_pending(mobile, request_id)
        with self._lock:
            now = self._now()
            events = self._attempts[mobile.device_id]
            while events and now - events[0] >= ATTEMPT_WINDOW:
                events.popleft()
            if len(events) >= MAX_ATTEMPTS_PER_PHONE:
                raise LinkDomainError("voice_rate_limited", "Too many voice attempts. Try again soon.", 429)
            events.append(now)

    def begin(self, mobile: PairedClient, request_id: str, action: VoiceAction, language: str, first_audio_digest: str) -> Confirmation:
        dashboard_access_service.require_pending(mobile, request_id)
        with self._lock:
            now = self._now()
            item = Confirmation(
                request_id=request_id,
                device_id=mobile.device_id,
                action=action,
                language=language,
                first_audio_digest=first_audio_digest,
                confirmation_id=f"vc_{secrets.token_urlsafe(24)}",
                expires_at=now + CONFIRM_TTL,
            )
            self._pending[(mobile.device_id, request_id)] = item
            return item

    def require_confirmation(self, mobile: PairedClient, request_id: str, confirmation_id: str, language: str) -> Confirmation:
        dashboard_access_service.require_pending(mobile, request_id)
        with self._lock:
            item = self._pending.get((mobile.device_id, request_id))
            if (
                item is None or not secrets.compare_digest(item.confirmation_id, confirmation_id)
                or item.language != language or self._now() >= item.expires_at
            ):
                self._pending.pop((mobile.device_id, request_id), None)
                raise LinkDomainError("voice_confirmation_expired", "Voice confirmation is invalid or expired.", 409)
            return item

    def commit(self, mobile: PairedClient, request_id: str, item: Confirmation) -> tuple[VoiceAction, DashboardLink | None]:
        """Atomic one-time voice confirmation; existing link policy still governs."""
        with self._lock:
            current = self._pending.get((mobile.device_id, request_id))
            if current != item or self._now() >= item.expires_at:
                raise LinkDomainError("voice_confirmation_expired", "Voice confirmation is invalid or expired.", 409)
            # The phone/request is checked again under the dashboard lock,
            # preventing a stale recording from approving an expired request.
            if item.action == "approve":
                link = dashboard_access_service.approve(mobile, request_id)
            else:
                dashboard_access_service.reject(mobile, request_id)
                link = None
            self._pending.pop((mobile.device_id, request_id), None)
            return item.action, link


dashboard_voice_service = DashboardVoiceService()
