# Mobile and dashboard architecture

Mario's React Native mobile app and React/Vite dashboard communicate with the
Application Backend only. Both use the existing pairing, bearer-token,
session, and WebRTC contracts.

## Mobile

- Expo SDK 58 with a native development client and react-native-webrtc.
- Expo Go is not supported because it lacks the native WebRTC module.
- The phone creates/ends its own session and publishes its camera track.
- Local recording, transcription requests, OCR/YOLO development controls, and
  speech output remain explicit user actions.
- The phone API base is a public URL such as
  http://192.168.x.x:8000/api/v1; worker tokens and Gemini keys never enter
  mobile configuration.

## Dashboard

- The Docker web service is exposed at http://localhost:5173.
- Vite proxies /api/v1 requests to the Windows FastAPI target in hybrid mode.
- Dashboard pairing and phone-owner approval are separate from server pairing.
- Active-session discovery returns only sessions authorized by an active
  phone-to-dashboard link.
- Dashboard bearer tokens and approval codes remain in runtime memory and must
  not be placed in URLs or logs.

## Samsung acceptance path

Start hybrid mode with scripts/start-hybrid.ps1, pair the phone and dashboard,
start a session, and confirm dashboard playback before testing AI. Health and
SDP success do not prove RTP media; inspect ICE state, moving video, and
backend frame statistics. Stop the phone session, confirm viewer cleanup, and
test a second session/reconnection.

See [installation](../getting-started/installation.md),
[testing](../development/testing.md), and the
[secure linking API reference](../../backend/docs/dashboard-linking.md).
