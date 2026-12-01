# Walklin demonstration guide

## Preparation

- Start Docker Desktop. Keep PostgreSQL data persistent; do not run `down -v`.
- Confirm the local Python 3.12 backend environment and YOLO checkpoint are
  present, and copy safe templates to ignored environment files if this is a
  fresh computer.
- Start Walklin with `scripts/start-hybrid.ps1`; use `-BackendPort 8001` when
  port 8000 belongs to MovieDiscovery. Keep worker ports 8090/8091/8092 and
  PostgreSQL 5433 unchanged in hybrid mode.
- Connect the phone to trusted Wi-Fi and save the current LAN API URL in mobile
  Settings. Do not embed a machine-specific address in the APK.

## Demonstration sequence

1. Show backend connectivity, discover/enroll the phone, and link the dashboard
   without a code.
2. Demonstrate touch approval and rejection, then the two-step voice approval
   and rejection flow. Show authorization revocation on mobile.
3. Start a camera session and show the live WebRTC dashboard stream, fullscreen
   and playback recovery.
4. Demonstrate a visual question with Gemini consent OFF (local response), OCR
   text, and YOLO objects. Keep cloud consent off unless a real Gemini request
   is the explicit demonstration goal.
5. Demonstrate typed and manual-voice questions, spoken response, and Hey Walklin
   activation/reactivation while the foreground session is active.
6. Stop the camera. With Image Retrieval off, show that historical retrieval is
   disabled. Opt in and ask a historical question; show timestamps, evidence,
   and confirmed/uncertain/no-evidence status as returned by the backend.
7. Explain that stored JPEGs may remain when retrieval is switched off, face
   blurring is fallible, and retention/deletion follows the configured backend
   policy. Do not display another user's/private records.

## Honest demonstration limits

The owner has installed the final APK and verified launch and backend
connectivity. Do not claim final-APK camera/AI/Memory/wake-word acceptance,
TalkBack acceptance, or live Gemini success until those exact checks are
performed. Duplicate phone registration is still pending coordination with
Maher.
