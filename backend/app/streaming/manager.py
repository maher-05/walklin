
import asyncio
import logging
import time

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Literal, Protocol
from uuid import uuid4

import numpy as np

from aiortc import RTCPeerConnection
from aiortc.contrib.media import MediaRelay
from aiortc.mediastreams import (
    MediaStreamError,
    MediaStreamTrack,
)
from av import VideoFrame
from fastapi import HTTPException


logger = logging.getLogger("walklin.streaming")


class FrameSubscriber(Protocol):
    """Optional non-blocking consumer for already-sampled frames."""

    def submit_sample(
        self,
        session_id: str,
        captured_at: datetime,
        image_bgr: np.ndarray,
    ) -> bool: ...

    async def end_session(self, session_id: str) -> None: ...


@dataclass
class SampledFrame:
    captured_at: datetime
    image_bgr: np.ndarray


@dataclass
class ViewerConnection:
    peer: RTCPeerConnection
    device_id: str
    track: MediaStreamTrack


@dataclass
class StreamState:
    session_id: str
    peer: RTCPeerConnection

    relay: MediaRelay = field(default_factory=MediaRelay)
    source_track: MediaStreamTrack | None = None

    started_at: datetime = field(
        default_factory=lambda: datetime.now(timezone.utc)
    )

    frames_received: int = 0
    frames_sampled: int = 0
    latest_frame_at: datetime | None = None
    last_sample_time: float = 0.0
    last_rtp_stats_time: float = 0.0

    samples: deque[SampledFrame] = field(
        default_factory=lambda: deque(maxlen=5)
    )

    consumer_task: asyncio.Task[None] | None = None

    viewers: dict[str, ViewerConnection] = field(
        default_factory=dict
    )


class StreamManager:

    def __init__(self) -> None:
        self._streams: dict[str, StreamState] = {}
        self._frame_subscriber: FrameSubscriber | None = None

    def set_frame_subscriber(
        self,
        subscriber: FrameSubscriber | None,
    ) -> None:
        """Attach an optional sampled-frame hook without changing relay flow."""
        self._frame_subscriber = subscriber

    def register(
        self,
        session_id: str,
        peer: RTCPeerConnection,
    ) -> StreamState:

        if session_id in self._streams:
            raise HTTPException(
                status_code=409,
                detail="This session already has a video publisher.",
            )

        state = StreamState(
            session_id=session_id,
            peer=peer,
        )

        self._streams[session_id] = state
        return state

    def attach_source(
        self,
        state: StreamState,
        track: MediaStreamTrack,
    ) -> None:

        if state.source_track is not None:
            track.stop()
            return

        state.source_track = track
        logger.info(
            "Publisher video track attached session=%s kind=%s track_id=%s",
            state.session_id,
            track.kind,
            getattr(track, "id", "unknown"),
        )
        receivers = state.peer.getReceivers()
        transceivers = state.peer.getTransceivers()
        logger.info(
            "Publisher video transport session=%s receivers=%s video_receivers=%s transceivers=%s",
            state.session_id,
            len(receivers),
            sum(receiver.track.kind == "video" for receiver in receivers),
            len(transceivers),
        )

        sample_track = state.relay.subscribe(
            track,
            buffered=False,
        )

        state.consumer_task = asyncio.create_task(
            self.consume_video(state, sample_track)
        )

    def add_viewer(
        self,
        session_id: str,
        peer: RTCPeerConnection,
        device_id: str,
        authorization_check: Callable[[], bool] | None = None,
    ) -> tuple[str, MediaStreamTrack]:

        # The caller may have awaited SDP processing since its first check.
        # Recheck at the last non-awaiting point before registering the viewer.
        if authorization_check is not None and not authorization_check():
            raise HTTPException(status_code=404, detail="Session not found.")

        state = self._streams.get(session_id)

        if state is None or state.source_track is None:
            raise HTTPException(
                status_code=409,
                detail="No video publisher is ready for this session.",
            )

        if len(state.viewers) >= 3:
            raise HTTPException(
                status_code=429,
                detail="Maximum of three viewers per session.",
            )

        viewer_id = uuid4().hex

        outgoing_track = state.relay.subscribe(
            state.source_track,
            buffered=False,
        )

        state.viewers[viewer_id] = ViewerConnection(
            peer=peer,
            device_id=device_id,
            track=outgoing_track,
        )

        return viewer_id, outgoing_track

    def publisher_state(
        self, session_id: str
    ) -> Literal["ready", "waiting_for_publisher"]:
        state = self._streams.get(session_id)
        if (
            state is None
            or state.source_track is None
            or state.peer.connectionState in ("failed", "closed")
        ):
            return "waiting_for_publisher"
        return "ready"

    async def close_viewers_for_dashboard(
        self,
        session_ids: set[str],
        dashboard_device_id: str,
    ) -> None:
        """Close only the revoked dashboard's viewers, never the publisher."""
        for session_id in session_ids:
            state = self._streams.get(session_id)
            if state is None:
                continue
            matches = [
                (viewer_id, viewer.peer)
                for viewer_id, viewer in state.viewers.items()
                if viewer.device_id == dashboard_device_id
            ]
            for viewer_id, peer in matches:
                await self.close_viewer(
                    session_id,
                    viewer_id,
                    expected_peer=peer,
                    requester_device_id=dashboard_device_id,
                )

    async def close_viewer(
        self,
        session_id: str,
        viewer_id: str,
        expected_peer: RTCPeerConnection | None = None,
        requester_device_id: str | None = None,
    ) -> None:

        # Explicitly check the stream before accessing it.
        state = self._streams.get(session_id)

        if state is None:
            return

        # Pylance now knows state is a StreamState.
        viewer = state.viewers.get(viewer_id)

        if viewer is None:
            return

        if (
            expected_peer is not None
            and viewer.peer is not expected_peer
        ):
            return

        if (
            requester_device_id is not None
            and viewer.device_id != requester_device_id
        ):
            raise HTTPException(
                status_code=403,
                detail="This viewer belongs to another device.",
            )

        state.viewers.pop(viewer_id, None)

        viewer.track.stop()

        if viewer.peer.connectionState != "closed":
            await viewer.peer.close()

    async def consume_video(
        self,
        state: StreamState,
        track: MediaStreamTrack,
    ) -> None:

        logger.info(
            "Receiving video for session %s",
            state.session_id,
        )

        try:
            while True:
                frame = await track.recv()

                if not isinstance(frame, VideoFrame):
                    continue

                captured_at = datetime.now(timezone.utc)

                state.frames_received += 1
                state.latest_frame_at = captured_at
                if time.monotonic() - state.last_rtp_stats_time >= 5.0:
                    state.last_rtp_stats_time = time.monotonic()
                    asyncio.create_task(self._log_inbound_rtp_stats(state))
                if state.frames_received == 1:
                    logger.info(
                        "First video frame received session=%s width=%s height=%s",
                        state.session_id,
                        frame.width,
                        frame.height,
                    )
                elif state.frames_received % 30 == 0:
                    logger.debug(
                        "Video frames received session=%s received=%s sampled=%s",
                        state.session_id,
                        state.frames_received,
                        state.frames_sampled,
                    )

                now = time.monotonic()

                if now - state.last_sample_time < 1.0:
                    continue

                state.last_sample_time = now

                scale = min(
                    1.0,
                    640 / frame.width,
                    480 / frame.height,
                )

                width = max(2, int(frame.width * scale))
                height = max(2, int(frame.height * scale))

                resized = frame.reformat(
                    width=width,
                    height=height,
                    format="bgr24",
                )

                sample = SampledFrame(
                    captured_at=captured_at,
                    image_bgr=resized.to_ndarray().copy(),
                )
                state.samples.append(sample)

                state.frames_sampled += 1
                if state.frames_sampled == 1:
                    logger.info(
                        "First video frame sampled session=%s width=%s height=%s",
                        state.session_id,
                        width,
                        height,
                    )

                # This must never await image processing or persistence.
                subscriber = self._frame_subscriber
                if subscriber is not None:
                    try:
                        subscriber.submit_sample(
                            state.session_id,
                            sample.captured_at,
                            sample.image_bgr,
                        )
                    except Exception:
                        logger.exception("Optional multimedia frame hook failed")

        except MediaStreamError:
            logger.info(
                "Video track ended for session %s",
                state.session_id,
            )

        except asyncio.CancelledError:
            raise

        except Exception:
            logger.exception(
                "Video processing failed for session %s",
                state.session_id,
            )

        finally:
            await self.close(
                state.session_id,
                expected_peer=state.peer,
            )

    async def _log_inbound_rtp_stats(self, state: StreamState) -> None:
        """Log sparse receiver counters without affecting frame processing."""
        try:
            receivers = [
                receiver for receiver in state.peer.getReceivers()
                if receiver.track.kind == "video"
            ]
            if not receivers:
                logger.warning(
                    "No video receiver available session=%s",
                    state.session_id,
                )
                return
            reports = []
            for receiver in receivers:
                stats = await receiver.getStats()
                reports.extend(stats.values())
            inbound = [
                report for report in reports
                if getattr(report, "type", None) == "inbound-rtp"
                and getattr(report, "kind", getattr(report, "mediaType", None)) == "video"
            ]
            if not inbound:
                logger.warning(
                    "No inbound video RTP report session=%s report_types=%s",
                    state.session_id,
                    sorted({getattr(report, "type", "unknown") for report in reports}),
                )
                return
            for report in inbound:
                logger.debug(
                    "Inbound video RTP session=%s packetsReceived=%s bytesReceived=%s framesDecoded=%s",
                    state.session_id,
                    getattr(report, "packetsReceived", None),
                    getattr(report, "bytesReceived", None),
                    getattr(report, "framesDecoded", None),
                )
        except Exception:
            logger.exception(
                "Inbound video RTP diagnostics failed session=%s",
                state.session_id,
            )

    def get_stats(self, session_id: str) -> dict:

        state = self._streams.get(session_id)

        if state is None:
            raise HTTPException(
                status_code=404,
                detail="No active video stream for this session.",
            )

        return {
            "session_id": session_id,
            "connection_state": state.peer.connectionState,
            "frames_received": state.frames_received,
            "frames_sampled": state.frames_sampled,
            "buffered_frames": len(state.samples),
            "viewers_connected": sum(
                connection.peer.connectionState == "connected"
                for connection in state.viewers.values()
            ),
            "latest_frame_at": state.latest_frame_at,
        }

    def get_samples(
        self,
        session_id: str,
    ) -> list[SampledFrame]:

        state = self._streams.get(session_id)

        if state is None:
            return []

        return list(state.samples)

    async def close(
        self,
        session_id: str,
        expected_peer: RTCPeerConnection | None = None,
    ) -> None:

        state = self._streams.get(session_id)

        if state is None:
            return

        if (
            expected_peer is not None
            and state.peer is not expected_peer
        ):
            return

        self._streams.pop(session_id, None)

        subscriber = self._frame_subscriber
        if subscriber is not None:
            try:
                await subscriber.end_session(session_id)
            except Exception:
                logger.exception("Optional multimedia session cleanup failed")

        viewers = list(state.viewers.values())
        state.viewers.clear()

        for viewer in viewers:
            viewer.track.stop()

            if viewer.peer.connectionState != "closed":
                await viewer.peer.close()

        task = state.consumer_task

        if (
            task is not None
            and task is not asyncio.current_task()
        ):
            task.cancel()

            await asyncio.gather(
                task,
                return_exceptions=True,
            )

        if state.peer.connectionState != "closed":
            await state.peer.close()

        state.samples.clear()

        logger.info(
            "Closed video stream for session %s",
            session_id,
        )

    async def shutdown(self) -> None:

        for session_id in list(self._streams):
            await self.close(session_id)


stream_manager = StreamManager()
