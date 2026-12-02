"""Unprompted, advisory obstacle warnings derived from YOLO detections.

This is the "warn without being asked" bonus feature. It is deliberately
conservative and honest:

* It only speaks about objects YOLO actually detected with enough confidence.
* It only warns when the object is large in the frame (a proxy for "close")
  and roughly in the middle of the image (a proxy for "in the walking path").
* Wording always says "possible" and never claims the path is safe or clear.
  The absence of a warning means nothing was detected, not that it is safe.
* A per-label cooldown stops the phone from repeating the same warning.

No identity, face, or person attribute is ever inferred: a person is only
announced as "a person".
"""
from __future__ import annotations

import threading
from collections import OrderedDict, deque
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from itertools import count
from typing import Iterable

# COCO classes that can physically block a walking path. Small handheld
# objects (cup, phone, book...) are intentionally excluded.
OBSTACLE_LABELS: dict[str, str] = {
    "person": "personne",
    "bicycle": "vélo",
    "car": "voiture",
    "motorcycle": "moto",
    "bus": "bus",
    "truck": "camion",
    "fire hydrant": "bouche d'incendie",
    "stop sign": "panneau stop",
    "bench": "banc",
    "dog": "chien",
    "suitcase": "valise",
    "chair": "chaise",
    "couch": "canapé",
    "potted plant": "plante en pot",
    "bed": "lit",
    "dining table": "table",
    "toilet": "toilettes",
    "tv": "écran",
    "refrigerator": "réfrigérateur",
    "door": "porte",
}

# Words the assistant must never use to describe the scene.
FORBIDDEN_WORDS = ("safe", "clear path", "sans danger", "sécurisé", "securise")


@dataclass(frozen=True)
class ProactiveAlert:
    alert_id: int
    session_id: str
    label: str
    text: str
    language: str
    confidence: float
    area_ratio: float
    proximity: str  # "near" or "very_near"
    created_at: datetime
    source_frame_captured_at: datetime | None

    def as_dict(self) -> dict:
        data = asdict(self)
        data["created_at"] = self.created_at.isoformat()
        data["source_frame_captured_at"] = (
            self.source_frame_captured_at.isoformat() if self.source_frame_captured_at else None
        )
        return data


def alert_text(label: str, language: str, proximity: str) -> str:
    """Short spoken sentence. Always hedged; never says the way is safe."""
    if language == "fr":
        name = OBSTACLE_LABELS.get(label, label)
        where = "très proche, juste devant vous" if proximity == "very_near" else "devant vous"
        return f"Attention : {name} possible {where}. Je ne peux pas confirmer que le passage est libre."
    where = "very close, straight ahead" if proximity == "very_near" else "ahead of you"
    article = "an" if label[:1] in "aeiou" else "a"
    return f"Caution: possibly {article} {label} {where}. I can't confirm the way is clear."


class ProactiveAlertEngine:
    """Turns raw detections into rate-limited warnings, per session."""

    def __init__(
        self,
        *,
        min_confidence: float = 0.5,
        min_area_ratio: float = 0.08,
        very_near_area_ratio: float = 0.25,
        center_band: tuple[float, float] = (0.2, 0.8),
        cooldown_seconds: float = 8.0,
        history_per_session: int = 20,
        max_sessions: int = 64,
        check_interval_seconds: float = 1.5,
    ) -> None:
        if not 0 <= min_confidence <= 1 or not 0 < min_area_ratio <= 1:
            raise ValueError("Invalid proactive alert thresholds")
        if not 0 <= center_band[0] < center_band[1] <= 1:
            raise ValueError("Invalid center band")
        self.min_confidence = min_confidence
        self.min_area_ratio = min_area_ratio
        self.very_near_area_ratio = very_near_area_ratio
        self.center_band = center_band
        self.cooldown_seconds = cooldown_seconds
        self.check_interval_seconds = check_interval_seconds
        self._history_per_session = history_per_session
        self._max_sessions = max_sessions
        self._ids = count(1)
        self._lock = threading.Lock()
        self._alerts: OrderedDict[str, deque[ProactiveAlert]] = OrderedDict()
        self._last_spoken: dict[tuple[str, str], datetime] = {}
        self._last_checked: dict[str, datetime] = {}

    # -- candidate selection -------------------------------------------------
    def candidate(self, detections: Iterable[dict], width: int, height: int) -> tuple[dict, float] | None:
        """Return the most prominent in-path obstacle and its area ratio."""
        if width <= 0 or height <= 0:
            return None
        frame_area = float(width * height)
        best: tuple[dict, float] | None = None
        for item in detections:
            try:
                label = str(item["label"])
                confidence = float(item["confidence"])
                x1, y1, x2, y2 = (float(v) for v in item["bbox_xyxy"])
            except (KeyError, TypeError, ValueError):
                continue
            if label not in OBSTACLE_LABELS or confidence < self.min_confidence:
                continue
            x1, x2 = max(0.0, min(x1, x2)), min(float(width), max(x1, x2))
            y1, y2 = max(0.0, min(y1, y2)), min(float(height), max(y1, y2))
            area_ratio = max(0.0, (x2 - x1) * (y2 - y1)) / frame_area
            if area_ratio < self.min_area_ratio:
                continue
            # The box must overlap the central walking corridor and reach the
            # lower half of the frame (objects on the floor in front of the user).
            band_left, band_right = self.center_band[0] * width, self.center_band[1] * width
            if x2 < band_left or x1 > band_right or y2 < 0.5 * height:
                continue
            if best is None or area_ratio > best[1]:
                best = (item, area_ratio)
        return best

    # -- public API ----------------------------------------------------------
    def should_check(self, session_id: str, now: datetime | None = None) -> bool:
        now = now or datetime.now(timezone.utc)
        with self._lock:
            last = self._last_checked.get(session_id)
            if last is not None and (now - last).total_seconds() < self.check_interval_seconds:
                return False
            self._last_checked[session_id] = now
            return True

    def evaluate(
        self,
        session_id: str,
        detections: Iterable[dict],
        width: int,
        height: int,
        language: str = "en",
        *,
        captured_at: datetime | None = None,
        now: datetime | None = None,
    ) -> ProactiveAlert | None:
        now = now or datetime.now(timezone.utc)
        found = self.candidate(list(detections), width, height)
        if found is None:
            return None
        item, area_ratio = found
        label = str(item["label"])
        key = (session_id, label)
        with self._lock:
            last = self._last_spoken.get(key)
            if last is not None and (now - last).total_seconds() < self.cooldown_seconds:
                return None
            proximity = "very_near" if area_ratio >= self.very_near_area_ratio else "near"
            alert = ProactiveAlert(
                alert_id=next(self._ids),
                session_id=session_id,
                label=label,
                text=alert_text(label, language, proximity),
                language=language,
                confidence=round(float(item["confidence"]), 4),
                area_ratio=round(area_ratio, 4),
                proximity=proximity,
                created_at=now,
                source_frame_captured_at=captured_at,
            )
            self._last_spoken[key] = now
            queue = self._alerts.setdefault(session_id, deque(maxlen=self._history_per_session))
            queue.append(alert)
            self._alerts.move_to_end(session_id)
            while len(self._alerts) > self._max_sessions:
                dropped, _ = self._alerts.popitem(last=False)
                self._forget_locked(dropped)
            return alert

    def recent(self, session_id: str, after_id: int = 0) -> list[ProactiveAlert]:
        with self._lock:
            return [a for a in self._alerts.get(session_id, ()) if a.alert_id > after_id]

    def forget(self, session_id: str) -> None:
        with self._lock:
            self._alerts.pop(session_id, None)
            self._forget_locked(session_id)

    def _forget_locked(self, session_id: str) -> None:
        self._last_checked.pop(session_id, None)
        for key in [k for k in self._last_spoken if k[0] == session_id]:
            self._last_spoken.pop(key, None)


proactive_alerts = ProactiveAlertEngine()
