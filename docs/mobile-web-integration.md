# Walklin mobile/web integration — November 11, 2026

Work is on `feature/mario-mobile-web`. No commit, push, merge, backend source edit, native dependency addition, environment recreation, or public API change was performed. Existing local configuration files and credentials were preserved.

## Initial audit

The initial working tree was clean. The repository contains real implementations in `mobile/`, `web/`, and `backend/`; `dashboard/`, `contracts/`, `multimedia/`, `scripts/`, `tests/`, and `docs/` initially contained placeholders. The root `.env.example` was empty. Mobile uses Expo 58, React Native, TypeScript, an existing native WebRTC development build, expo-camera, expo-audio, expo-speech, and AsyncStorage. It has a custom two-screen navigator, not Expo Router. That navigator was preserved as requested; no router migration or native rebuild dependency was introduced. Web uses React/Vite and conditional page navigation, retaining Live Session while changing tabs.

Both clients originally hardcoded a historical LAN address. Mobile already created sessions, captured video without audio, gathered ICE and posted publisher SDP. Web already gathered ICE, posted viewer SDP and attached remote video. Neither SDP success nor an ICE connection alone proves that a person observed moving phone frames.

FastAPI has **no CORS middleware**. A real ASGI request with Origin, Access-Control-Request-Method POST, and authorization/content-type request headers returns **405** for OPTIONS `/api/v1/webrtc/offer`, without Access-Control-Allow-Origin. This occurs before endpoint authentication; changing the bearer token or the offer body cannot fix preflight. A test-only CORSMiddleware wrapper returns 200 for approved origins and rejects another origin.

Pairing is in-memory, single-use, six digits; an exchange rotates the next code. Tokens expire after eight hours; restart clears credentials and sessions. Session creation/end require the owning mobile token. Paired dashboards can view **any** session under the current backend policy; there is no per-user sharing relationship. The existing WebRTC API accepts publisher/viewer roles, returns an optional viewer_id, exposes stream statistics and a viewer DELETE route, and limits viewers to three. Both backend and clients use empty ICE-server lists: this is a same-LAN development setup, not cross-network connectivity support.

The backend still imports OCR/detection into the application process. Service separation into a private AI Engine remains Maher's Architecture V2 work. Client code does not connect to that engine. The mobile question list stores text locally with explicit unavailable-answer text; it is not server history. Web timeline/conversation panels remain empty, awaiting contracts. Some old demo translation keys remain unused; no simulated assistant answer is introduced or shown as real data.

## Changes and modified files

| Files | Change and reason |
| --- | --- |
| `mobile/src/services/apiConfig.ts`, `mobile/.env.example` | Explicit, validated public Application Backend base URL; no machine-specific fallback. Missing configuration becomes a request error rather than preventing the dashboard from loading. |
| `mobile/src/services/walklinApi.ts` | Uses Expo public configuration. HTTP errors expose status only, because FastAPI validation bodies can echo credentials. Existing pairing/session/publisher payloads remain unchanged. |
| `mobile/src/screens/DashboardScreen.tsx`, `mobile/src/types/assistant.ts` | Ref lock prevents overlapping Start/Stop; request generations reject late capture results. Camera permission is checked before session creation. Active reflects the real peer connection, with bounded initial connection and recovery waits. Failed server termination retains the session for Stop retry. Background/unmount stops media and attempts server termination. Session ID is selectable on screen. |
| `mobile/src/screens/DashboardScreen.tsx` | RTCView previews the **same WebRTC stream**; an idle placeholder replaces the competing expo-camera preview. The camera is only opened when starting the assistant. Native WebRTC capture still publishes video only. Recorder permission, busy guards, TTS/playback interruption, audio-mode restoration and cleanup improve microphone ownership. Microphone status means recording, not permission granted. Existing layout, colors, components, and English/French controls remain. |
| `mobile/src/services/webrtcService.ts` | ICE wait removes its listeners and rejects if the publisher closes/fails while gathering. Existing non-trickle SDP contract is preserved. |
| `mobile/src/services/speechService.ts`, `mobile/src/screens/SettingsScreen.tsx` | Selects an actually installed English/French voice instead of a Samsung-specific ID; cancellation generation prevents late queued speech. Native speech callbacks report speaking/completion/error. Missing voices produce visible feedback; settings speech stops on exit. Removes diagnostic voice-list logging. |
| `web/vite.config.ts`, `web/.env.example` | Same-origin `/api/v1` development proxy with configurable Application Backend target. Optional absolute Vite URL supports separately hosted APIs. |
| `web/src/services/api.ts` | Bounded, abortable requests and safe localized status-based errors. Does not render backend validation bodies or tokens. |
| `web/src/services/viewer.ts` | One owner for session validation, peer creation, receive-only video, ICE wait, remote stream, initial timeout, transient disconnection recovery, closure and viewer DELETE. Late successful responses after cancellation also release their viewer. |
| `web/src/pages/LiveSessionPage.tsx` | Integrates the viewer service; localized authentication/session/network feedback, retry through reconnect, explicit playback recovery, accessible connection announcements and awaited-video state. LIVE requires a browser playing event; manual observation remains the demo acceptance criterion. |
| `web/src/pages/DashboardPage.tsx`, `web/src/App.tsx` | Replaces the pairing-only placeholder with a real **dashboard** exchange and passes the resulting token in React memory to Live Session. Phone pairing is separate. No token is written to localStorage or logs. Existing token input still supports manually supplied dashboard credentials. |
| `web/src/constants/translations.ts` | Corrects development/privacy wording now that real streaming and pairing are implemented. |
| `tests/client-integration.test.mjs` | Node tests with injected native/browser doubles, API contract checks and a lightweight mobile hook harness. No new test dependency. |
| `tests/backend_compatibility.py` | Read-only backend tests with actual ASGI routing, authentication, CORS reproduction and real aiortc synthetic video relay. Test credentials remain inside the process and are captured rather than printed. |
| `scripts/mobile-eslint.config.mjs` | Focused mobile syntax/safety lint using existing web tooling, without installing new packages. This is narrower than a full Expo lint preset. |
| `docs/maher-cors-proposal.patch` | Exact, unapplied backend proposal. `git apply --check` succeeds. |
| `README.md`, `docs/mobile-web-integration.md` | Integration status, configuration, verification instructions, limitations and coordination report. |

## Assistant and voice states

Inactive, starting, active, stopping, stopped and error reflect the session/media lifecycle. The display reports **recording** only while the local recorder is recording, and **speaking** only after a native TTS callback. Local recording does not implement speech recognition. Processing/listening-for-questions are deliberately not asserted: no question orchestration/recognition contract exists. No fake timed processing, answer, or wake-word success is used.

There is no wake-word or speech-recognition dependency in this build. Expo audio recording and TTS do not implement “Hey Walklin.” Foreground wake-word recognition needs an approved recognizer/engine, language and acoustic requirements, microphone ownership coordination, and likely a native development-build change. That decision requires approval before adding dependencies. Manual Start works independently. Background listening is not implemented; backgrounding stops media and attempts to end the session.

Important limits: an offline/expired-token server cleanup cannot be guaranteed. Within the mounted dashboard, Stop retains the session for retry. Cleanup on navigation/unmount is best effort; if it fails and the screen/app is discarded, the in-memory backend session can remain active. Maher needs an expiry/heartbeat/recovery policy. Do not represent local camera release as confirmed server termination. On a sustained network failure, use Stop to end the retained mobile session, then Start a fresh session and reconnect the dashboard with the new ID. No automatic duplicate publisher or invented ICE-restart endpoint is used.

## Configuration and exact start commands

Use three PowerShell terminals. Run commands from the repository root unless a `Set-Location` is shown. `npm.cmd`/`npx.cmd` avoid the machine's PowerShell execution-policy block on npm.ps1. Existing node_modules and both Python environments are retained.

1. Find your laptop's **current Wi-Fi IPv4** with `ipconfig`. Use that address only in your local configuration. Connect phone and laptop to the same non-isolated Wi-Fi. Phone `localhost` means the phone itself.
2. Create `mobile/.env.local` from `mobile/.env.example` **only if that local file does not already exist**. Set `EXPO_PUBLIC_API_BASE_URL=http://<current-laptop-ip>:8000/api/v1`. Replace the placeholder; do not put tokens/codes here. Expo public variables are bundled public values. Restart Metro after changes and rebuild the JavaScript bundle for deployed builds. No native dependency was added by these changes.
3. Web needs no env file for laptop-local development: Vite forwards `/api/v1` to `http://127.0.0.1:8000`. If the backend is on another host, set `WALKLIN_BACKEND_PROXY_TARGET` in `web/.env.local`. If the browser should call an API on another origin directly, set `VITE_API_BASE_URL` to its full HTTP(S) `/api/v1` URL; that requires approved CORS and a web rebuild. Leave this unset for the development proxy.

Backend terminal (the existing `.venv312` successfully imports the complete app here; `.venv` lacks PaddleOCR):

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin
& .\backend\.venv312\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port 8000
```

Do not use `--reload` during the demo: reload clears in-memory pairing/session state. Use your own already-working environment if different; do not recreate it. Allow the development Python server through Windows Firewall for the private Wi-Fi network if necessary.

Mobile terminal:

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\mobile
npx.cmd expo start --dev-client --port 8081 --clear
```

Use `--port 8082` if 8081 is occupied. Open the existing Android **development build**, not Expo Go, and select/scan Metro's development-client link. Camera streaming is unavailable in Expo Go because the project uses native react-native-webrtc.

Web terminal:

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\web
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open `http://localhost:5173` on the laptop. For a future container deployment, Vite's development proxy does not exist in `dist`: configure the web server/reverse proxy to forward `/api/v1` to the **Application Backend** (for example its Docker service name), or build with an approved absolute public API URL and CORS. Never use the private AI Engine as either target. HTTPS pages require HTTPS API access. Host-only ICE candidates also need an approved reachable ICE/deployment design before claiming Docker/cross-network media support.

## Automated results

| Command | Result |
| --- | --- |
| `node --test tests/client-integration.test.mjs` | 17/17 passed. Configuration, mobile pairing/session/publisher payloads, redaction, authentication errors, viewer SDP/track lifecycle, cancellation/late-answer cleanup, failure/recovery, TTS language selection/cancellation, mobile duplicate Start, Stop, denied permissions, failed Stop retry, unmount during capture, French accessible label, publisher answer application and cancellation during ICE gathering. |
| `mobile/node_modules/.bin/tsc.cmd --noEmit -p mobile/tsconfig.json` from root | Passed. |
| `npm.cmd run build` from `web` | Passed TypeScript project compilation and Vite production build. |
| `npm.cmd run lint` from `web` | Passed existing ESLint configuration. |
| `node web/node_modules/eslint/bin/eslint.js --no-config-lookup --config scripts/mobile-eslint.config.mjs mobile/src mobile/App.tsx` | Passed focused mobile lint. |
| `backend/.venv312/Scripts/python.exe tests/backend_compatibility.py` | 6/6 passed, including real synthetic publisher → backend → viewer frames, increasing timestamps, statistics and cleanup. Also public paths/schema, authorization, token expiry, ended/missing sessions, and OPTIONS reproduction/proposed middleware validation. |
| `git apply --check docs/maher-cors-proposal.patch` | Passed; patch is **not applied**. |
| Existing `backend/tests/manual/test_ocr.py` under `.venv312` | Passed after an approved outside-sandbox retry for PaddleOCR cache access. Model weights were downloaded by the existing benchmark into the user's model cache, outside Git. Initialization 38.56 s; first inference 965.44 ms; average warm inference 386.81 ms. This benchmark prints OCR output/timings and has no assertion suite. |

The first web compilation attempt used the repository root without a tsconfig and failed; it was rerun successfully in `web`. `npm` initially hit Windows execution policy, resolved with `npm.cmd`. The first OCR attempt failed on a sandbox-denied cache lock directory; the approved retry completed. Initial added-test harness failures were fixed in the harness (a recursive default argument), then all tests passed. The Node runner emits a harmless module-type warning for importing mobile TypeScript; mobile package module semantics were preserved.

Client tests inject media/permission doubles; they prove handler logic, not Android hardware behavior or React rendering/accessibility correctness. Synthetic backend frames are generated in-process, not sent by the phone or displayed in a browser. The CORS reproduction test intentionally asserts the currently missing middleware; once Maher approves/applies the change, update it to assert the corrected production behavior with origin rejection retained.

## Physical Android and laptop checklist — waiting for user results

Use these status labels in your notes: **Passed automatically**, **Passed on a physical device**, **Failed**, **Blocked by backend**, **Not yet tested**. At this handoff, **all physical-device/browser scenarios below are Not yet tested**. No moving phone video was observed by the agent.

1. Start FastAPI, Expo and Vite with the commands above. Keep their terminals open. Confirm laptop `http://127.0.0.1:8000/api/v1/health` responds with status ok.
2. On the phone, open `http://<current-laptop-ip>:8000/api/v1/health` in its browser. If this fails, resolve IP/Wi-Fi isolation/firewall before pairing. This browser health check tests reachability only.
3. Open the Walklin development build. Tap Connect and enter the current six-digit server pairing code **locally**. Expect successful mobile pairing. Do not paste codes/tokens in chat, screenshots or Git.
4. The backend prints a **new** code after that exchange. In the laptop web Dashboard, enter the new code and click **Pair browser**. Expect “Browser paired.” The web token is passed automatically to Live Session; no Swagger token copying is required. A reload discards it, requiring another pairing.
5. On the phone tap **Start Assistant** once. Grant camera permission if asked. Check the session ID displayed below the control. Starting should change to Active only when WebRTC connects. The same captured stream should appear in the phone preview. SDP completion in logs is supporting evidence only; it does not prove media.
6. Copy only the session ID into the laptop Live Session input. Leave the automatically supplied dashboard token intact. Click **View Live Camera**. Expect Connecting, then Connected/awaiting video, then LIVE when playback begins. If autoplay is blocked, use **Play video** or the native video controls.
7. Point the phone at a harmless moving object, wave your hand, and move the camera slowly. **Observe changing frames in the laptop browser for at least 20 seconds.** Record Passed on a physical device only if those moving phone frames are visible. Record any exact safe error and HTTP status if they are not; do not send request headers, pairing responses or credentials.
8. On the phone tap **Stop Assistant**. Confirm the camera indicator and preview stop, the backend session GET reports ended using local Swagger authorization if needed, and the laptop stream stops. A final frozen image is not evidence that media continues; use the disconnected feedback and backend session status. Confirm phone microphone recording/playback and TTS stop as applicable.
9. Start another assistant session; use its **new** session ID on the laptop and connect again. Confirm moving frames again. Disconnect/reconnect the web viewer several times; it must not exhaust the three-viewer limit.
10. While inactive, deny camera permission in Android settings and try Start. Expect an actionable error and no new backend session. Restore permission and retry. Deny microphone permission separately; recording should fail clearly while video-only assistant startup remains usable.
11. Test recording locally: Start Recording, speak, Stop Recording, Play Recording. Confirm no transcription/question success is claimed. Start/Stop the assistant while recording; ensure recording/playback and TTS do not compete. Test English and French, slow/normal/fast TTS, voice feedback disabled, Test Voice, and unavailable Android voice packs. Use TalkBack to check labels, focus order, status announcements and button targets. These need real-device judgment.
12. Try an arbitrary invalid dashboard token, then pair again to recover. Try a missing session ID and an old ended session ID. Expect localized authentication/not-found/ended feedback and no stuck connecting state. Test an eight-hour-expired token when available; backend automatic expiry coverage already passed.
13. Disconnect Wi-Fi briefly, restore it within ten seconds, and observe recovery. For a sustained outage, expect error/disconnect; restore connectivity, Stop/retry ending the mobile session, then Start and connect using the new ID. Network changes that alter reachable ICE candidates can require a fresh session; cross-network TURN is not configured.
14. Stop the backend temporarily. Expect bounded request/connection errors, local camera cleanup, and a Stop retry if server termination cannot be confirmed. Restarting the backend clears credentials: pair both clients again. Do not interpret an error as a successful stop request.
15. Tap Start/Stop rapidly, cancel a web connection while connecting, switch mobile settings, background/foreground the phone, and close/reopen the web page. Confirm released camera/microphone resources and no duplicate peers/sessions. Mobile settings navigation currently unmounts the dashboard, ending the session best-effort and clearing in-memory mobile pairing; pair again on return. The web retains Live Session across its tabs by existing design, so use Disconnect when finished.

Stop here and report results for steps 1–9 first: backend health reachable from phone, mobile paired, browser paired, publisher Active, viewer state, **moving frames observed yes/no**, Stop/session ended, and second-session reconnect. Only send sanitized messages/status codes.

## Required backend work and approval

The unapplied [CORS proposal](maher-cors-proposal.patch) adds only CORSMiddleware and configurable explicit allowed origins. It allows GET/POST/DELETE and Authorization/Content-Type; it does not enable credentialed cookies, exempt protected endpoints from authentication, change API schemas, or expose an AI route. `WALKLIN_ALLOWED_ORIGINS` is a comma-separated server setting, defaulting to localhost/127.0.0.1 port 5173. Origins include scheme/host/port, no path or trailing slash. Add actual deployed dashboard origins explicitly. OPTIONS is handled by middleware; no invented OPTIONS endpoint is needed. See the [FastAPI CORS documentation](https://fastapi.tiangolo.com/tutorial/cors/).

No approval is needed for the already implemented frontend Vite proxy. Approval **is required before applying this backend patch**, because the user's request explicitly reserves Maher's backend changes for review. Keep the patch unapplied until approval.

Other coordination requirements: session TTL/heartbeat and offline cleanup; defined token refresh/re-pair/recovery policy; dashboard-to-session sharing authorization policy; publisher-disconnection and session-ended notification semantics; deployment ICE/STUN/TURN policy and reachable candidates; finalized Application Backend ↔ private AI Engine split. Existing in-memory policies should not be represented as production-ready.

## Proposed future contracts — unapproved, no endpoints invented

| Capability | Data/behavior to agree with Maher before wiring clients |
| --- | --- |
| Questions | Session reference, stable question ID, text/audio input rules, language, client idempotency key, timestamps, asynchronous status, answer text, failure/cancellation and retry semantics. |
| Speech recognition | Foreground audio format/codec/rate/duration/size limits, upload/stream mechanism owned by Application Backend, partial/final transcript events, permissions, retention and recognition errors. |
| Timeline/history | Session ownership, ordered timestamps, stable item IDs, pagination/cursors, retention/deletion, timezone conventions, missing/expired data and transport polling/event semantics. |
| Evidence | Frame/evidence IDs, capture timestamp, relationship to question/answer, authorized image access, expiry, MIME/dimensions, bounding-box coordinates/units, OCR/object confidence metadata and provenance. |
| Orchestration events | Listening/processing/speaking meanings, job completion/error, correlation IDs, event ordering, reconnect cursor/deduplication and session-ended events. |
| Discovery and access | How a dashboard discovers a mobile session, grants/revokes access, token role/expiry and session sharing constraints. |

Existing frontend types model only published pairing, session and SDP responses. Local saved-question records remain local. No speculative HTTP service or client-to-AI route was added. Wait for finalized Architecture V2 documentation before replacing the empty history/evidence panels or connecting recorded audio.

## Architecture V2 assessment and next steps

The modified clients are compatible with the documented existing Application Backend contracts and have a single configurable Application Backend target. The private AI Engine is never accessed. The existing backend itself is still monolithic for vision and in-memory for auth/session coordination, so full service-separation readiness depends on Maher's implementation and final API documentation. No frontend work here assumes new AI endpoints.

Next: complete physical steps 1–9, then failure/accessibility/voice cases; review the CORS proposal with Maher for direct-origin hosting; finalize session recovery/ICE and future contracts. Native permission, TalkBack, actual phone preview, TTS audibility and real moving browser video are unverified until the user supplies device results. Expo API references checked against installed SDK 58: [audio](https://docs.expo.dev/versions/v58.0.0/sdk/audio/), [camera](https://docs.expo.dev/versions/v58.0.0/sdk/camera/), [speech](https://docs.expo.dev/versions/v58.0.0/sdk/speech/).

Message to Maher (prepared only; not sent):

> I hardened mobile session/WebRTC cleanup and dashboard viewer lifecycle, replaced hardcoded LAN URLs with configuration, and connected real dashboard pairing. Existing public payloads are unchanged; clients call only the Application Backend. Client tests and six backend compatibility tests pass, including synthetic publisher → FastAPI → viewer video frames. Physical Android → browser moving video still needs our manual run. OPTIONS `/api/v1/webrtc/offer` reproducibly returns 405 because FastAPI has no CORS middleware. Local Vite proxying works around browser cross-origin access; a minimal configurable CORS patch is prepared for your review, not applied. Please confirm session expiry/offline cleanup, sharing/token recovery and deployment ICE policy, then finalize question/audio/history/evidence contracts for V2. No direct AI Engine access or speculative API integration was added.
