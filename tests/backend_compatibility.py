"""Read-only integration tests of existing backend routes; no AI inference.

Run from the repository root with an existing backend environment.
Pairing codes and tokens exist only in this process and are never printed.
"""
import asyncio
import contextlib
import io
from pathlib import Path
import re
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

import httpx
from aiortc import RTCPeerConnection, RTCConfiguration, RTCSessionDescription, VideoStreamTrack
from starlette.middleware.cors import CORSMiddleware
from app.main import app
from app.api.sessions import sessions
from app.core.auth import pairing_service
from app.core.dashboard_links import dashboard_link_service


class BackendCompatibility(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        sessions.clear()
        dashboard_link_service.reset()
        self.output = io.StringIO()
        self.capture = contextlib.redirect_stdout(self.output)
        self.capture.__enter__()
        self.lifespan = app.router.lifespan_context(app)
        await self.lifespan.__aenter__()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.peers = []

    async def asyncTearDown(self):
        for peer in self.peers:
            await peer.close()
        await self.client.aclose()
        await self.lifespan.__aexit__(None, None, None)
        self.capture.__exit__(None, None, None)

    async def pair(self, role):
        code = re.findall(r"Pairing code: (\d{6})", self.output.getvalue())[-1]
        response = await self.client.post("/api/v1/pairing/exchange", json={
            "pairing_code": code, "device_name": "Compatibility test", "client_type": role,
        })
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(set(data), {"access_token", "token_type", "expires_in_seconds", "device_id"})
        return data, {"Authorization": "Bearer " + data["access_token"]}

    async def session(self):
        mobile, headers = await self.pair("mobile")
        response = await self.client.post("/api/v1/sessions", headers=headers, json={
            "device_id": mobile["device_id"], "language": "fr", "source_type": "phone",
        })
        self.assertEqual(response.status_code, 201)
        return response.json()["session_id"], headers

    async def authorize_dashboard(self, owner, dashboard):
        request = await self.client.post("/api/v1/dashboard/link-requests", headers=dashboard)
        self.assertEqual(request.status_code, 201)
        payload = {"approval_code": request.json()["approval_code"]}
        preview = await self.client.post("/api/v1/mobile/dashboard-links/preview", headers=owner, json=payload)
        self.assertEqual(preview.status_code, 200)
        approval = await self.client.post("/api/v1/mobile/dashboard-links/approve", headers=owner, json=payload)
        self.assertEqual(approval.status_code, 201)

    async def test_reenrollment_creates_a_new_identity_without_inheriting_dashboard_access(self):
        settings = {"WALKLIN_MOBILE_AUTO_ENROLL_ENABLED": "1", "WALKLIN_DASHBOARD_CODE_FREE_ENABLED": "1"}
        async def enroll():
            response = await self.client.post("/api/v1/pairing/mobile/auto-enroll", json={"device_name": "Same phone"})
            self.assertEqual(response.status_code, 201)
            device = response.json()
            return device["device_id"], {"Authorization": "Bearer " + device["access_token"]}

        with patch.dict("os.environ", settings):
            original_id, original_headers = await enroll()
            request = await self.client.post("/api/v1/dashboard/connection-requests", json={
                "mobile_device_id": original_id, "dashboard_name": "Compatibility dashboard",
            })
            self.assertEqual(request.status_code, 201)
            connection = request.json()
            approval = await self.client.post(
                f"/api/v1/mobile/dashboard-connection-requests/{connection['request_id']}/approve",
                headers=original_headers,
            )
            self.assertEqual(approval.status_code, 201)
            claim = await self.client.post(
                f"/api/v1/dashboard/connection-requests/{connection['request_id']}/claim",
                json={"claim_secret": connection["claim_secret"]},
            )
            self.assertEqual(claim.status_code, 200)
            dashboard_headers = {"Authorization": "Bearer " + claim.json()["credentials"]["access_token"]}
            replacement_id, replacement_headers = await enroll()
            self.assertNotEqual(original_id, replacement_id)
            phones = await self.client.get("/api/v1/dashboard/available-phones")
            self.assertEqual({phone["device_id"] for phone in phones.json()["phones"]}, {original_id, replacement_id})
            links = await self.client.get("/api/v1/mobile/dashboard-links", headers=original_headers)
            self.assertEqual(len(links.json()["links"]), 1)
            links = await self.client.get("/api/v1/mobile/dashboard-links", headers=replacement_headers)
            self.assertEqual(links.json()["links"], [])
            session = await self.client.post("/api/v1/sessions", headers=replacement_headers, json={
                "device_id": replacement_id, "language": "en", "source_type": "phone",
            })
            self.assertEqual(session.status_code, 201)
            session_id = session.json()["session_id"]
            try:
                denied = await self.client.get(f"/api/v1/sessions/{session_id}", headers=dashboard_headers)
                self.assertEqual(denied.status_code, 404)
            finally:
                await self.client.post(f"/api/v1/sessions/{session_id}/end", headers=replacement_headers)

    async def test_health_and_public_schema(self):
        health = await self.client.get("/api/v1/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(set(health.json()), {"service", "status", "version"})
        paths = (await self.client.get("/openapi.json")).json()["paths"]
        for path, method in [("/api/v1/health", "get"), ("/api/v1/pairing/exchange", "post"),
                             ("/api/v1/sessions", "post"), ("/api/v1/sessions/{session_id}", "get"),
                             ("/api/v1/sessions/{session_id}/end", "post"), ("/api/v1/webrtc/offer", "post")]:
            self.assertIn(method, paths[path])

    async def test_session_authorization_and_idempotent_stop(self):
        sid, owner = await self.session()
        _, other = await self.pair("mobile")
        _, dashboard = await self.pair("dashboard")
        self.assertEqual((await self.client.get(f"/api/v1/sessions/{sid}", headers=other)).status_code, 403)
        self.assertEqual((await self.client.get(f"/api/v1/sessions/{sid}", headers=dashboard)).status_code, 404)
        await self.authorize_dashboard(owner, dashboard)
        self.assertEqual((await self.client.get(f"/api/v1/sessions/{sid}", headers=dashboard)).status_code, 200)
        self.assertEqual((await self.client.post(f"/api/v1/sessions/{sid}/end", headers=dashboard)).status_code, 403)
        for _ in range(2):
            result = await self.client.post(f"/api/v1/sessions/{sid}/end", headers=owner)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["status"], "ended")
        self.assertEqual((await self.client.get("/api/v1/sessions/missing", headers=dashboard)).status_code, 404)

    async def test_invalid_and_expired_tokens(self):
        sid, _ = await self.session()
        data, headers = await self.pair("dashboard")
        from datetime import datetime, timedelta, timezone
        from dataclasses import replace
        import hashlib
        key = hashlib.sha256(data["access_token"].encode()).hexdigest()
        pairing_service._tokens[key] = replace(pairing_service._tokens[key], expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
        self.assertEqual((await self.client.get(f"/api/v1/sessions/{sid}", headers=headers)).status_code, 401)
        self.assertEqual((await self.client.get(f"/api/v1/sessions/{sid}", headers={"Authorization": "Bearer invalid-test-value"})).status_code, 401)

    async def test_preflight_reproduces_405_and_proposed_middleware_handles_it(self):
        headers = {"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST",
                   "Access-Control-Request-Headers": "authorization,content-type"}
        response = await self.client.options("/api/v1/webrtc/offer", headers=headers)
        self.assertEqual(response.status_code, 405)
        self.assertNotIn("access-control-allow-origin", response.headers)
        # This wrapper is test-only: the backend source remains unchanged.
        proposed = CORSMiddleware(app, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                                  allow_credentials=False, allow_methods=["GET", "POST", "DELETE"],
                                  allow_headers=["Authorization", "Content-Type"])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=proposed), base_url="http://test") as client:
            response = await client.options("/api/v1/webrtc/offer", headers=headers)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["access-control-allow-origin"], "http://localhost:5173")
            response = await client.options("/api/v1/webrtc/offer", headers={**headers, "Origin": "https://unapproved.test"})
            self.assertEqual(response.status_code, 400)

    async def test_offer_authorization_and_validation(self):
        sid, owner = await self.session()
        _, dashboard = await self.pair("dashboard")
        body = {"session_id": sid, "role": "publisher", "type": "offer", "sdp": "invalid"}
        self.assertEqual((await self.client.post("/api/v1/webrtc/offer", headers=dashboard, json=body)).status_code, 403)
        self.assertEqual((await self.client.post("/api/v1/webrtc/offer", headers=owner, json=body)).status_code, 422)
        await self.client.post(f"/api/v1/sessions/{sid}/end", headers=owner)
        self.assertEqual((await self.client.post("/api/v1/webrtc/offer", headers=owner, json=body)).status_code, 409)

    async def test_synthetic_video_publisher_backend_viewer_frames_and_cleanup(self):
        sid, owner = await self.session()
        _, dashboard = await self.pair("dashboard")
        publisher = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        viewer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        self.peers.extend([publisher, viewer])
        publisher.addTrack(VideoStreamTrack())
        received = asyncio.get_running_loop().create_future()

        @viewer.on("track")
        def on_track(track):
            if not received.done(): received.set_result(track)

        async def negotiate(peer, role, headers, expected_status=200):
            if peer.localDescription is None:
                await peer.setLocalDescription(await peer.createOffer())
            response = await self.client.post("/api/v1/webrtc/offer", headers=headers, json={
                "session_id": sid, "role": role, "type": "offer", "sdp": peer.localDescription.sdp,
            })
            self.assertEqual(response.status_code, expected_status)
            if expected_status != 200:
                return None
            answer = response.json()
            self.assertEqual(answer["type"], "answer")
            await peer.setRemoteDescription(RTCSessionDescription(sdp=answer["sdp"], type="answer"))
            return answer

        await negotiate(publisher, "publisher", owner)
        viewer.addTransceiver("video", direction="recvonly")
        await negotiate(viewer, "viewer", dashboard, expected_status=404)
        await self.authorize_dashboard(owner, dashboard)
        answer = await negotiate(viewer, "viewer", dashboard)
        track = await asyncio.wait_for(received, 15)
        first = await asyncio.wait_for(track.recv(), 15)
        second = await asyncio.wait_for(track.recv(), 15)
        self.assertGreater(second.pts, first.pts)
        stats = await self.client.get(f"/api/v1/webrtc/sessions/{sid}/stats", headers=dashboard)
        self.assertGreater(stats.json()["frames_received"], 0)
        response = await self.client.delete(f"/api/v1/webrtc/sessions/{sid}/viewers/{answer['viewer_id']}", headers=dashboard)
        self.assertEqual(response.status_code, 204)
        self.assertEqual((await self.client.post(f"/api/v1/sessions/{sid}/end", headers=owner)).status_code, 200)


if __name__ == "__main__":
    unittest.main(verbosity=2)
