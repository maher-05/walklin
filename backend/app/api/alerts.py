"""Proactive (unprompted) obstacle warnings for the owning phone.

The phone polls this endpoint while a session is active and Proactive Warnings
are switched on. Each poll may trigger at most one YOLO check on the newest
sampled frame (rate limited per session, sharing the single CPU detection
gate), then returns any warnings the phone has not spoken yet.

The response never states that the path is safe; ``limitation`` is returned so
clients can show it next to the warnings.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.ai_engine.client import AIEngineBusy, AIEngineFailure, AIEngineTimeout, AIEngineUnavailable
from app.api.objects import detection_flight_gate
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.perception.proactive import proactive_alerts
from app.streaming.manager import stream_manager

router = APIRouter(prefix="/sessions", tags=["Proactive warnings"])
logger = logging.getLogger(__name__)
MAX_FRAME_AGE_SECONDS = 3.0
CHECK_TIMEOUT_SECONDS = 8.0
LIMITATION = (
    "Advisory only. Warnings come from object detection on the camera image; "
    "no warning does not mean the way is safe."
)


class AlertItem(BaseModel):
    alert_id: int
    label: str
    text: str
    language: str
    confidence: float
    area_ratio: float
    proximity: str
    created_at: datetime
    source_frame_captured_at: datetime | None = None


class AlertsResponse(BaseModel):
    session_id: str
    check: Literal["checked", "rate_limited", "no_frame", "stale_frame", "busy", "unavailable"]
    alerts: list[AlertItem]
    limitation: str = LIMITATION


@router.get("/{session_id}/alerts", response_model=AlertsResponse)
async def poll_alerts(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
    after: Annotated[int, Query(ge=0)] = 0,
) -> AlertsResponse:
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can receive warnings")
    if session.status != SessionStatus.ACTIVE:
        proactive_alerts.forget(session_id)
        raise HTTPException(409, "Session has ended")

    check = "rate_limited"
    if proactive_alerts.should_check(session_id):
        samples = stream_manager.get_samples(session_id)
        if not samples:
            check = "no_frame"
        else:
            sample = samples[-1]
            if (datetime.now(timezone.utc) - sample.captured_at).total_seconds() > MAX_FRAME_AGE_SECONDS:
                check = "stale_frame"
            else:
                image = sample.image_bgr.copy()
                try:
                    result = await detection_flight_gate.run(image, CHECK_TIMEOUT_SECONDS, background=True)
                    proactive_alerts.evaluate(
                        session_id,
                        result.get("detections", []) if isinstance(result, dict) else [],
                        int(result.get("image_width", image.shape[1])),
                        int(result.get("image_height", image.shape[0])),
                        session.language,
                        captured_at=sample.captured_at,
                    )
                    check = "checked"
                except AIEngineBusy:
                    check = "busy"
                except (asyncio.TimeoutError, AIEngineTimeout, AIEngineUnavailable, AIEngineFailure) as exc:
                    logger.info("Proactive check skipped (%s)", type(exc).__name__)
                    check = "unavailable"

    alerts = [AlertItem(**{k: v for k, v in a.__dict__.items() if k != "session_id"})
              for a in proactive_alerts.recent(session_id, after)]
    return AlertsResponse(session_id=session_id, check=check, alerts=alerts)
