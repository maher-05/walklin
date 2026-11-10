import asyncio
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import numpy as np
import pytest
from aiortc.mediastreams import MediaStreamError
from av import VideoFrame
from fastapi import HTTPException

from app.streaming.manager import SampledFrame, StreamManager


class FakePeer:
    connectionState = "connected"

    def __init__(self) -> None:
        self.close = AsyncMock()


class OneFrameTrack:
    def __init__(self, frame: VideoFrame) -> None:
        self._frame = frame
        self._served = False

    async def recv(self) -> VideoFrame:
        if self._served:
            raise MediaStreamError
        self._served = True
        return self._frame


def test_unknown_stream_results_are_safe() -> None:
    manager = StreamManager()

    assert manager.get_samples("missing") == []
    with pytest.raises(HTTPException, match="No active video stream") as error:
        manager.get_stats("missing")
    assert error.value.status_code == 404


def test_sample_buffer_is_bounded_and_returned_as_a_new_list() -> None:
    manager = StreamManager()
    state = manager.register("session-1", FakePeer())

    for value in range(6):
        state.samples.append(
            SampledFrame(
                captured_at=datetime.now(timezone.utc),
                image_bgr=np.full((2, 2, 3), value, dtype=np.uint8),
            )
        )

    samples = manager.get_samples("session-1")
    assert len(samples) == 5
    assert samples[0].image_bgr[0, 0, 0] == 1
    samples.pop()
    assert len(manager.get_samples("session-1")) == 5


def test_consumer_copies_sampled_frame_data(monkeypatch) -> None:
    manager = StreamManager()
    state = manager.register("session-1", FakePeer())
    source = np.zeros((4, 4, 3), dtype=np.uint8)
    track = OneFrameTrack(VideoFrame.from_ndarray(source, format="bgr24"))
    monkeypatch.setattr(manager, "close", AsyncMock())

    asyncio.run(manager.consume_video(state, track))

    assert state.frames_received == 1
    assert state.frames_sampled == 1
    sampled = state.samples[0].image_bgr
    source[:, :, :] = 255
    assert not np.shares_memory(sampled, source)
    assert np.all(sampled == 0)


def test_close_removes_state_and_closes_peer() -> None:
    manager = StreamManager()
    peer = FakePeer()
    manager.register("session-1", peer)

    asyncio.run(manager.close("session-1"))

    assert manager.get_samples("session-1") == []
    peer.close.assert_awaited_once()
