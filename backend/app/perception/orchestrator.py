"""Consent-aware Gemini-first perception policy.

This module contains provider selection only; frame buffering, authentication,
and multimedia persistence remain owned by their existing layers.
"""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from app.ai_engine.client import (
    AIEngineAuthFailure,
    AIEngineBusy,
    AIEngineFailure,
    AIEngineInvalidModel,
    AIEngineInvalidRequest,
    AIEngineRateLimited,
    AIEngineTimeout,
    AIEngineUnavailable,
)

Result = dict[str, object]
Runner = Callable[[], Awaitable[Result]]
_RECOVERABLE = (
    asyncio.TimeoutError,
    AIEngineTimeout,
    AIEngineBusy,
    AIEngineAuthFailure,
    AIEngineInvalidModel,
    AIEngineInvalidRequest,
    AIEngineRateLimited,
    AIEngineUnavailable,
    AIEngineFailure,
)


async def run_gemini_first(
    *,
    provider: str,
    cloud_consent: bool,
    cloud_runner: Runner,
    local_runner: Runner,
) -> tuple[Result, bool, str | None]:
    """Run one user-requested perception operation with bounded fallback."""
    if provider == "gemini" and cloud_consent:
        try:
            return await cloud_runner(), False, None
        except _RECOVERABLE as exc:
            return await local_runner(), True, type(exc).__name__
    reason = "consent_not_granted" if provider == "gemini" else "cloud_provider_not_selected"
    return await local_runner(), True, reason
