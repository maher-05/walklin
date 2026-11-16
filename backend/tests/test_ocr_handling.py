import asyncio
import io
import socket
import threading
import urllib.error

import numpy as np
import pytest

from app.ai_engine import client as engine_client
from app.ai_engine.client import (
    AIEngineBusy,
    AIEngineFailure,
    AIEngineTimeout,
    AIEngineUnavailable,
)
from app.api.ocr import OCRFlightGate


@pytest.fixture
def configured_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("WALKLIN_AI_ENGINE_TOKEN", "test-token")


def test_http_500_is_inference_failure_not_unavailable(
    monkeypatch: pytest.MonkeyPatch, configured_engine: None
) -> None:
    def raise_http_error(*_args: object, **_kwargs: object) -> object:
        raise urllib.error.HTTPError("http://engine", 500, "error", {}, io.BytesIO())

    monkeypatch.setattr(engine_client.urllib.request, "urlopen", raise_http_error)

    with pytest.raises(AIEngineFailure):
        engine_client.recognize(np.zeros((2, 2, 3), dtype=np.uint8), "en", 1)


def test_connection_and_transport_timeout_are_distinct(
    monkeypatch: pytest.MonkeyPatch, configured_engine: None
) -> None:
    def connection_refused(*_args: object, **_kwargs: object) -> object:
        raise urllib.error.URLError(ConnectionRefusedError())

    monkeypatch.setattr(engine_client.urllib.request, "urlopen", connection_refused)
    with pytest.raises(AIEngineUnavailable):
        engine_client.recognize(np.zeros((2, 2, 3), dtype=np.uint8), "en", 1)

    def timed_out(*_args: object, **_kwargs: object) -> object:
        raise socket.timeout()

    monkeypatch.setattr(engine_client.urllib.request, "urlopen", timed_out)
    with pytest.raises(AIEngineTimeout):
        engine_client.recognize(np.zeros((2, 2, 3), dtype=np.uint8), "en", 1)


def test_http_429_is_reported_as_busy(
    monkeypatch: pytest.MonkeyPatch, configured_engine: None
) -> None:
    def raise_busy(*_args: object, **_kwargs: object) -> object:
        raise urllib.error.HTTPError("http://engine", 429, "busy", {}, io.BytesIO())

    monkeypatch.setattr(engine_client.urllib.request, "urlopen", raise_busy)
    with pytest.raises(AIEngineBusy):
        engine_client.recognize(np.zeros((2, 2, 3), dtype=np.uint8), "en", 1)


def test_single_flight_remains_closed_after_waiter_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = threading.Event()
    release = threading.Event()

    def slow_recognize(*_args: object, **_kwargs: object) -> dict:
        started.set()
        release.wait(timeout=2)
        return {"text": "done"}

    monkeypatch.setattr("app.api.ocr.recognize", slow_recognize)

    async def exercise() -> None:
        gate = OCRFlightGate()
        with pytest.raises(asyncio.TimeoutError):
            await gate.run(object(), "en", 0.01)
        assert started.wait(timeout=1)
        with pytest.raises(AIEngineBusy):
            await gate.run(object(), "en", 0.01)
        release.set()
        for _ in range(50):
            if gate._task is None:
                break
            await asyncio.sleep(0.01)
        assert gate._task is None

    asyncio.run(exercise())
