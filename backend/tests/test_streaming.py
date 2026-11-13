import asyncio
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import numpy as np
import pytest
from aiortc.mediastreams import MediaStreamError
from av import VideoFrame
from fastapi import HTTPException

from app.streaming.manager import SampledFrame, StreamManager, ViewerConnection
from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.mock_repository import MockMultimediaRepository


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


class RecordingSubscriber:
    def __init__(self) -> None:
        self.samples: list[tuple[str, datetime, np.ndarray]] = []
        self.ended: list[str] = []

    def submit_sample(self, session_id, captured_at, image_bgr) -> bool:
        self.samples.append((session_id, captured_at, image_bgr.copy()))
        return True

    async def end_session(self, session_id: str) -> None:
        self.ended.append(session_id)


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


def test_optional_frame_subscriber_receives_each_new_sample(monkeypatch) -> None:
    manager = StreamManager()
    subscriber = RecordingSubscriber()
    manager.set_frame_subscriber(subscriber)
    state = manager.register("session-1", FakePeer())
    track = OneFrameTrack(VideoFrame.from_ndarray(np.zeros((4, 4, 3), dtype=np.uint8), format="bgr24"))
    monkeypatch.setattr(manager, "close", AsyncMock())

    asyncio.run(manager.consume_video(state, track))

    assert len(subscriber.samples) == 1
    assert subscriber.samples[0][0] == "session-1"


def test_mock_coordinator_can_consume_a_stream_sample(monkeypatch) -> None:
    async def scenario() -> None:
        manager = StreamManager()
        coordinator = MultimediaCoordinator(MockMultimediaRepository())
        await coordinator.start()
        manager.set_frame_subscriber(coordinator)
        state = manager.register("session-1", FakePeer())
        track = OneFrameTrack(
            VideoFrame.from_ndarray(np.zeros((4, 4, 3), dtype=np.uint8), format="bgr24")
        )
        monkeypatch.setattr(manager, "close", AsyncMock())

        await manager.consume_video(state, track)
        await coordinator.queue.join()

        assert coordinator.statistics()["rejected"] == 1
        await coordinator.shutdown()

    asyncio.run(scenario())


def test_close_removes_state_and_closes_peer() -> None:
    manager = StreamManager()
    peer = FakePeer()
    manager.register("session-1", peer)

    asyncio.run(manager.close("session-1"))

    assert manager.get_samples("session-1") == []
    peer.close.assert_awaited_once()


def test_revoked_dashboard_cleanup_preserves_other_viewers_and_publisher() -> None:
    class FakeTrack:
        def __init__(self) -> None:
            self.stopped = False

        def stop(self) -> None:
            self.stopped = True

    manager = StreamManager()
    publisher = FakePeer()
    state = manager.register("session-1", publisher)
    revoked_peer, retained_peer = FakePeer(), FakePeer()
    revoked_track, retained_track = FakeTrack(), FakeTrack()
    state.viewers["revoked"] = ViewerConnection(revoked_peer, "dashboard-a", revoked_track)
    state.viewers["retained"] = ViewerConnection(retained_peer, "dashboard-b", retained_track)

    asyncio.run(manager.close_viewers_for_dashboard({"session-1"}, "dashboard-a"))

    assert "revoked" not in state.viewers
    assert "retained" in state.viewers
    assert revoked_track.stopped
    assert not retained_track.stopped
    revoked_peer.close.assert_awaited_once()
    retained_peer.close.assert_not_awaited()
    publisher.close.assert_not_awaited()
