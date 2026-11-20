import logging
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal

from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.core.dashboard_links import dashboard_link_service
from app.streaming.manager import stream_manager

logger = logging.getLogger("walklin.webrtc")
router = APIRouter(prefix="/webrtc", tags=["WebRTC"])


class WebRTCOffer(BaseModel):
    session_id: str
    role: Literal["publisher", "viewer"]
    sdp: str = Field(min_length=1, max_length=100_000)
    type: Literal["offer"]


class WebRTCAnswer(BaseModel):
    sdp: str
    type: Literal["answer"]
    viewer_id: str | None = None


class StreamStats(BaseModel):
    session_id: str
    connection_state: str
    frames_received: int
    frames_sampled: int
    buffered_frames: int
    viewers_connected: int
    latest_frame_at: datetime | None = None


@router.get("/viewer-test", include_in_schema=False)
def viewer_test_page() -> FileResponse:
    page = Path(__file__).resolve().parent.parent / "static" / "webrtc_viewer_test.html"
    return FileResponse(page)


@router.post("/offer", response_model=WebRTCAnswer)
async def handle_offer(
    offer: WebRTCOffer,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> WebRTCAnswer:
    session = lookup_session(offer.session_id)
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Cannot connect to an ended session.")

    if offer.role == "publisher":
        if client.client_type != "mobile" or session.device_id != client.device_id:
            raise HTTPException(403, "Only the session owner can publish video.")
    elif client.client_type != "dashboard":
        raise HTTPException(403, "Only a paired dashboard can view video.")
    elif not dashboard_link_service.authorized(client, session.device_id):
        raise HTTPException(404, "Session not found.")

    if "m=video" not in offer.sdp:
        raise HTTPException(422, "WebRTC offer must contain video.")

    peer = RTCPeerConnection(configuration=RTCConfiguration(iceServers=[]))
    viewer_id: str | None = None

    @peer.on("connectionstatechange")
    async def on_connection_state_change() -> None:
        logger.info("%s %s connection: %s", offer.role, offer.session_id, peer.connectionState)
        if peer.connectionState in ("failed", "closed"):
            if offer.role == "publisher":
                await stream_manager.close(offer.session_id, expected_peer=peer)
            elif viewer_id is not None:
                await stream_manager.close_viewer(
                    offer.session_id, viewer_id, expected_peer=peer
                )

    @peer.on("iceconnectionstatechange")
    async def on_ice_connection_state_change() -> None:
        logger.info(
            "%s %s ICE connection: %s",
            offer.role,
            offer.session_id,
            peer.iceConnectionState,
        )

    try:
        if offer.role == "publisher":
            state = stream_manager.register(offer.session_id, peer)

            @peer.on("track")
            def on_track(track) -> None:
                if track.kind == "video":
                    stream_manager.attach_source(state, track)
                else:
                    track.stop()

        await peer.setRemoteDescription(
            RTCSessionDescription(sdp=offer.sdp, type=offer.type)
        )

        if offer.role == "publisher":
            if state.source_track is None:
                raise HTTPException(422, "No incoming video track in the offer.")
        else:
            viewer_id, video_track = stream_manager.add_viewer(
                offer.session_id,
                peer,
                client.device_id,
                authorization_check=lambda: dashboard_link_service.authorized(
                    client, session.device_id
                ),
            )
            peer.addTrack(video_track)

        answer = await peer.createAnswer()
        await peer.setLocalDescription(answer)
        if peer.localDescription is None:
            raise RuntimeError("Could not create a WebRTC answer.")
        logger.info(
            "WebRTC offer accepted role=%s session=%s connection=%s ice=%s",
            offer.role,
            offer.session_id,
            peer.connectionState,
            peer.iceConnectionState,
        )

        return WebRTCAnswer(
            sdp=peer.localDescription.sdp,
            type="answer",
            viewer_id=viewer_id,
        )

    except HTTPException:
        if offer.role == "publisher":
            await stream_manager.close(offer.session_id, expected_peer=peer)
        elif viewer_id is not None:
            await stream_manager.close_viewer(offer.session_id, viewer_id, expected_peer=peer)
        await peer.close()
        raise
    except Exception as exc:
        logger.exception("WebRTC negotiation failed")
        if offer.role == "publisher":
            await stream_manager.close(offer.session_id, expected_peer=peer)
        elif viewer_id is not None:
            await stream_manager.close_viewer(offer.session_id, viewer_id, expected_peer=peer)
        await peer.close()
        raise HTTPException(400, "WebRTC negotiation failed.") from exc


@router.get("/sessions/{session_id}/stats", response_model=StreamStats)
def get_stream_stats(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> StreamStats:
    session = lookup_session(session_id)
    if client.client_type == "dashboard":
        if not dashboard_link_service.authorized(client, session.device_id):
            raise HTTPException(404, "Session not found.")
    elif session.device_id != client.device_id:
        raise HTTPException(403, "Not allowed to view this stream.")
    return StreamStats(**stream_manager.get_stats(session_id))


@router.delete(
    "/sessions/{session_id}/viewers/{viewer_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def disconnect_viewer(
    session_id: str,
    viewer_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> None:
    if client.client_type != "dashboard":
        raise HTTPException(403, "Only a dashboard can disconnect its viewer.")
    await stream_manager.close_viewer(
        session_id, viewer_id, requester_device_id=client.device_id
    )
