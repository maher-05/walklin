# Walklin hands-free assistant

The Samsung Galaxy A57 was physically verified by the project owner at
the Phase 8.2 commit ad0d7e92fe44a762f2e09549f4f2888aea81d146 on
mario/phase8.2-handsfree-conversation. Test the subsequent changes separately.

## Windows and USB startup

From the Phase 8 source checkout, run these commands in Windows PowerShell.
The default backend location is the sibling checkout named walklin. Use
-BackendRoot to select a different checkout, and -BackendPython, -OcrPython,
-YoloPython, or -SpeechPython to override interpreter paths.

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase8-local.ps1 -Mode Check
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase8-local.ps1 -Mode Start

Start checks for local dependencies and model files before launching missing
services. HTTP readiness confirms the service responds on the expected
interface. Inference can still be warming up. Existing services are reused.
When bringing up part of a previously started stack, supply its existing
WALKLIN_AI_ENGINE_TOKEN in the current shell. The backend, OCR, YOLO and
speech worker must agree on the same token. A clean start creates a token in
the current process environment. To retain it for reuse within the current
PowerShell session, invoke the script directly in that session instead of
starting a child shell. Keep worker logs local. The development backend's
stdout can contain its rotating pairing code.

Start Metro in a separate terminal and leave it running.

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase8-local.ps1 -Mode Metro

Connect and authorize the phone for USB debugging, then apply both reverse
mappings and open the installed development client. Repeat this command
after USB is reconnected. Use -Serial when several devices are connected.

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\phase8-local.ps1 -Mode Phone

Run the dashboard from the source checkout in a separate terminal.

    Set-Location web
    npm.cmd run dev

The Vite proxy forwards API traffic to port 8000. Only the Application Backend
and Metro are mapped to the phone. The workers listen on localhost.

## Measuring turn latency

Set EXPO_PUBLIC_WALKLIN_TIMING=1 before starting the development Metro
session. Logs include elapsed times for microphone handoff, recorder
initialization, the recording window, finalizing, transcription, the
camera-question request, speaking and the delay before initiating rearm.
The turn data includes a first-turn marker for each mounted coordinator.
Server processing metrics are recorded separately when the response provides
them. Logs omit audio, transcripts, answers, images, session IDs and tokens.

These are sampled worker timings from local CPU runs. Each row has one first
and one repeat inference using matching input. There is no device or network
time in these measurements.

| Worker and input | First inference | Repeat inference |
| --- | ---: | ---: |
| Faster Whisper base, synthetic Windows speech | 3,743 ms including lazy loading | 1,175 ms |
| PaddleOCR, synthetic WALKLIN TEST sign | 1,037 ms after 9,451 ms startup load | 611 ms |
| YOLO, repository test image | 4,659 ms including lazy loading | 127 ms |

The authenticated backend also read the synthetic sign through an isolated
loopback OCR worker in 1,760 ms. The same check rejected wrong-owner, missing
and stale frames, and verified the manual no-cloud fallback. The controlled
image was inserted into the real session frame buffer.

Whisper reused its process-local model. The first request included model
initialization. OCR already loads at startup in the Phase 8 worker. Complete
wake onset, camera capture, TTS startup and rearm-completion measurements
require the device. Per-stage server timing is needed to separate upload,
inference and answer formatting reliably across processes.

## Local questions and backend follow-up

Hands-free uses the existing owner-authenticated POST
/api/v1/sessions/{session_id}/questions endpoint. The backend uses a frame from
the matching active session, rejects absent frames and frames older than five
seconds, and rechecks session status after inference. Manual visual questions
use /visual-questions. Its local fallback is available with the cloud switch
off. Cloud consent applies to one submission for the selected session.

For Maher:

- Extend question intent recognition and supported object labels in
  backend/app/api/questions.py and its grounded vocabulary. The existing
  presence and count path handles cup, laptop and person. Add bilingual
  chair and sign phrasing, token boundaries and inflections, and scoped
  confidence handling. Keep the current response and authentication contract.
- Validate count accuracy against overlapping boxes, expose or threshold
  OCR confidence where supported, and distinguish weak evidence from
  confirmed absence. A follow-up referring to a prior object needs an explicit
  backend contract for the confirmed referent, bound to the same session and
  checked against a fresh frame.
- Add optional timing fields for frame selection, worker inference and
  formatting, and profile same-process Whisper startup warming with the
  cached model before reporting a mobile latency gain.
- To enable broader local reasoning, verify an installed image-capable model
  and wire it into the active visual question route under the Application
  Backend. The code has an Ollama client, while the active Gemini-first route
  falls back to OCR or YOLO. Keep deployment explicit and retain the local
  OCR/YOLO fallback when the provider is unavailable.

## Android background and release

Foreground wake is tied to the active assistant screen, active paired camera
session and Android focus. Leaving the foreground or losing focus cancels
the turn and stops the wake listener. Android 14 and later enforce the
microphone and camera foreground-service types and while-in-use permissions.
An opt-in microphone service would have to start while eligible, provide a
visible service notification with a Stop action, and own audio independently
of the React screen. A camera service would need its own eligibility and
consent. The current architecture does not implement either service. The
system-selected VoiceInteractionService operates under a separate assistant
role. Screen-off listening and camera continuity need Samsung power,
notification and permission testing before they can be offered.

- [Android foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types)
- [Android VoiceInteractionService](https://developer.android.com/reference/android/service/voice/VoiceInteractionService)
- [Samsung background app management](https://developer.samsung.com/mobile/app-management.html)

Release requires the pinned Sherpa classes, model assets and four ABI
library sets. Debug can still use the stub when provisioning is absent.
To prepare an Android build from an already populated archive cache, use
py -3.12 mobile/modules/walklin-wake-word/provision.py --cache <cache-path>.
The provisioner verifies archive hashes and can fetch missing archives, so
use an already populated cache for an offline build. Use the existing Expo
prebuild and Android Gradle workflow described in phase81-wake-word-samsung.md.
The local production JavaScript export succeeds. Building the release AAR
offline requires additional cached React Android, Hermes and lint artifacts.
Verify app signing and the signed app's wake behavior on-device before
distribution.

## Samsung test checklist

1. Open the development client, pair, explicitly approve a dashboard link,
   check live playback and fullscreen, and confirm that revocation removes
   dashboard access.
2. With a fresh camera session, grant microphone permission, wait for wake
   listening, say Hey Walklin, and ask an English or French question about
   visible text or objects. Check recording duration, transcript, visible and
   spoken answer, and automatic rearm. Ask a second question immediately after
   rearm and ensure Walklin's own answer never triggers a recording.
3. Try silence, brief background noise, quiet speech, a natural pause and a
   long utterance. Check manual recording, local question submission with the
   cloud switch off, Pause and Resume, and interrupted playback.
4. Interrupt a turn during recording, transcription, camera analysis and
   playback by ending or replacing the session. Also test backgrounding,
   screen lock, disabling microphone permission and camera interruption.
   Check that the old answer never appears after replacement and wake remains
   stopped while the app is ineligible.
5. Test a stale or absent camera frame, an unavailable worker and a lost
   backend connection. Check the recovery message, explicit release recovery
   if needed, and a successful subsequent question. Reconnect USB and repeat
   the Phone command to check recovery of the reverse mappings.
6. Capture the opt-in timing logs with a fresh app and a fresh worker, followed
   by several repeat turns. Compare the recordings in the same environment.
