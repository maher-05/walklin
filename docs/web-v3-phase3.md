# Walklin V3 — Phase 3

Implementation date: 14 November 2026. Branch: `mario/frontend-v2`.
Local work only: no commit, push, merge, PR, deployment, backend change or AI Engine change.

## Implemented dashboard

- Four destinations: Dashboard, Live Session, Device Linking and Settings. Hash routes (`#dashboard`, `#live`, `#linking`, `#settings`) support refresh and browser Back/Forward. Existing default navigation and advanced session/token diagnostics remain available.
- Responsive sidebar becomes a two-column navigation grid on compact screens. Shared mobile colors (`#0B1220`, `#141F31`, `#2B3D56`, `#36D6C5`), 24/32px card radii, 48px controls and a 4:3 camera stage follow the existing mobile theme.
- Backend status uses the actual unauthenticated `/api/v1/health` response, independent of browser credentials. Serial ten-second probes abort on unmount and suppress stale results.
- Overview retains real authorized-phone and session counts, backend browser pairing, setup instructions and shortcuts to camera/linking. Removed static camera/microphone rows that could imply unsupported device telemetry.
- Browser pairing remains a six-digit server-code exchange. Eight-digit phone approval has its own page, pending/approved/cancelled/expired feedback, authoritative expiry reconciliation, copy action and clipboard failure feedback. Generating a code never authorizes a phone.
- Live session retains discovery, phone names, session selection, genuine received-media playback, fullscreen, pause/resume viewer, explicit retry, statistics and authorized advanced diagnostics. LIVE still requires the video's playback event and a connected peer, not merely an SDP answer.
- Viewer start is idempotent, including concurrent calls. Closed owners cannot allocate another peer. Existing abort fences, late-answer viewer deletion, receiver cleanup, peer close and authorization polling remain intact. `pagehide` releases the viewer on refresh/navigation using the existing keepalive DELETE.
- Authorization expiry now leaves an explicit message at application level after credentials are cleared. Revoked phone links remain authoritative independently of session discovery.
- English/French and reduced-motion preferences are browser-local. OS reduced motion still applies. Document language follows selection; storage write failures are announced. Skip-to-content, active navigation, keyboard pairing submission, native buttons/selects, visible focus and live feedback support keyboard/screen-reader access.
- The viewer remains mounted when navigating between dashboard pages, preserving the previous navigation behavior and avoiding duplicate peers. Device linking has a single owner in the application; Live Session links to that page.

## Mobile improvements

The Phase 2 layout and Router ownership remain intact.

- Front/rear camera switching changes constraints on the existing live video track. It preserves resolution constraints, removes a pinned device ID, awaits native success and guards duplicate taps. It rejects unavailable/ended/remote tracks and reports failure. It does not create another session or renegotiate the publisher. Native lens behavior is **not yet verified on Samsung**.
- Existing permission recovery, Start/Stop operation lock, failed-Stop ownership retention, publisher connection timeout, background teardown and language/voice preference persistence remain covered by regression tests.
- Recording displays elapsed duration and stops at a 120-second foreground timer limit. The timer is cleaned up on unmount; existing application interruption cleanup stops capture in the background. Repeated start calls cannot start an already-recording recorder.
- Playback waits for speech cancellation, checks recording/session-operation conflicts again before playing, reports playback errors and exposes a separate Stop action that pauses and rewinds. Recording and playback stay local; the most recent recording URI remains memory-only.
- Speech replay uses the last actual message accepted by the available-voice selector. No message is synthesized if none has been spoken. Existing English/French voice matching, speed, test voice, cancellation generation and unavailable/error feedback remain. Local tools expose Stop speech; replay and voice testing pause recording playback. Question-save announcements are suppressed while recording, audio preparation or playback is active.
- Local question drafts support add, edit, cancel edit, delete and confirmed clear-all. Updates preserve original creation timestamps and persist before changing displayed history. Failed writes preserve history. Failed reads cannot silently overwrite unreadable stored history. Input is disabled during writes and duplicate mutations are locked.

## Contracts and security

No public route, method, request body, response parser, bearer role or backend implementation changed. Existing contracts remain the source of truth in `contracts/` and client contract services.

Used routes remain `/health`, `/pairing/exchange`, existing dashboard-link request/preview/approve/list/revoke routes, session discovery/detail/create/end, `/webrtc/offer` and viewer DELETE. All paths are relative to configured `/api/v1`. There is no private AI connection or new public API.

Six-digit backend authentication and eight-digit dashboard linking remain separate. The phone must review and explicitly approve a dashboard. Tokens stay in memory, never localStorage. Browser refresh requires pairing again. No credential, IP or pairing-code constants were introduced. Errors continue to redact server response bodies. Revocation continues to close local media promptly; failed remote cleanup cannot be guaranteed during outages.

## Future AI boundary and omitted features

Local question drafts, local recordings and Expo speech remain clearly separate from backend assistant results. Existing typed session/link contracts and abortable request/viewer owners provide the current integration boundary; no speculative answer schema was added.

Maher must supply the question submission contract (transport, auth/ownership, supported text/audio inputs, response schema, error schema, cancellation semantics), OCR delivery contract, and any streamed answer/event contract. Audio upload/transcription, AI answers, OCR, fabricated analytics, cloud preferences and direct private-engine calls are deliberately absent.

No server-side preferences or denial status were invented. Linking shows only statuses supported by the current contract. Session-list disappearance is treated as waiting for a publisher; the existing API does not provide a distinct historical session-ended event in that list. A terminal media track/peer and explicit session errors remain visible in the viewer.

## Verification

- Frontend Node suite: **65 passed, 0 failed**, including 12 additional checks for navigation/settings/overview, health and stale probes, viewer idempotence, camera constraints, audio conflicts/limit/cleanup, question mutations/read failures and speech replay. Existing authorization, expiry reconciliation, revocation, session lifecycle, stale request and native-double tests remain unchanged in strength.
- Backend regression plus the existing compatibility suite: **40 passed**. Initial invocation without `PYTHONPATH=backend` failed import discovery; the corrected invocation passed. Pytest emitted one cache-write permission warning, unrelated to tests.
- Web TypeScript/Vite production build: passed. Web ESLint: passed after correcting a text encoding issue.
- Mobile TypeScript: passed.
- Expo dependency check: completed but reports recommended updates: installed `expo@58.0.22` versus `~58.0.25`, `expo-audio@58.0.11` versus `~58.0.12`, `expo-dev-client@58.0.18` versus `~58.0.20`, `expo-speech@58.0.3` versus `~58.0.4`, and `react-native-safe-area-context@5.10.1` versus `~5.11.1`. Runtime dependencies were not upgraded as part of this UI/functionality work.
- Mobile lint: attempted. Expo automatically installed/configured temporary lint tooling and reported **9 errors and 7 warnings**. Running that same tooling against the original HEAD versions of the three error-bearing files reproduced all **9 baseline errors** (5 in LinkedDashboards, 3 in useAssistantSession, 1 in usePreferences). These concern React compiler ref/effect/immutability rules; they are not hidden or disabled. Automatic package/config/lockfile edits were restored to avoid adding unrelated development dependencies. Installed tooling may remain in ignored node_modules until the next npm ci. The repository still has no configured mobile lint script. Mobile lint is not a passing acceptance gate; it needs a scoped follow-up.
- No browser automation or physical Samsung verification was performed. Unit/component tests use browser/native doubles; they do not demonstrate actual camera, microphone, lens switching, fullscreen, TalkBack or network delivery.
- Protected `tests/backend_compatibility.py` remains byte-for-byte unchanged from the user's starting worktree: SHA256 `8205191B4160E8C977C1DA4505C6B3710F036F99DCE9A932C255CDBCE4336AFD`.

## Windows setup and commands

Use separate PowerShell terminals. `.cmd` avoids this machine's PowerShell script execution restriction for npm/npx. Existing runtime dependencies were reused. Temporary development lint setup was removed from tracked changes. For a clean checkout, install from lockfiles first.

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin
py -3.12 -m venv backend\.venv312
.\backend\.venv312\Scripts\python.exe -m pip install -r backend\requirements.txt -r backend\requirements-dev.txt
$env:PYTHONPATH = 'backend'
.\backend\.venv312\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\web
npm.cmd ci
# If absent: Copy-Item .env.example .env.local
# Configure WALKLIN_BACKEND_PROXY_TARGET for your existing backend.
npm.cmd run dev
```

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\mobile
npm.cmd ci
# If absent: Copy-Item .env.example .env.local
# Replace <laptop-ip> in EXPO_PUBLIC_API_BASE_URL with your actual LAN address.
# Never put credentials in this file. Use the existing Samsung development build.
npx.cmd expo start --dev-client
```

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin
node --test tests/*.test.mjs
$env:PYTHONPATH = 'backend'
.\backend\.venv312\Scripts\python.exe -m pytest backend/tests tests/backend_compatibility.py -q
Set-Location web
npm.cmd run build
npm.cmd run lint
Set-Location ..\mobile
npx.cmd tsc --noEmit
npx.cmd expo install --check
# The repository has no mobile ESLint configuration. This command offers automatic setup;
# the temporary check above was run without retaining its dependency/config edits.
npx.cmd expo lint --no-cache
```

The unchanged WebRTC implementation uses no STUN/TURN servers. Test phone/backend/viewer on a reachable LAN. The Vite development proxy avoids browser CORS for development; deployed hosting must provide its own same-origin proxy or existing authorized CORS configuration. Do not modify the backend to bypass authentication or approval. Obtain fresh six-digit codes from the existing development server workflow, not from documentation constants.

## Samsung acceptance checklist

1. Open the existing development build, verify English/French, speed and voice settings survive restart. Verify OS reduced-motion behavior.
2. Deny camera/microphone, retry, then recover through Android Settings. No session should be created on camera denial.
3. Pair with a fresh six-digit code. Start, observe genuine publishing, Stop, Start again. Rapid taps must not allocate duplicates.
4. While streaming, switch rear/front/rear. Check preview and browser feed, rotation and camera-in-use failures; the same session should remain active.
5. Background/foreground and interrupt camera access. Capture must stop; failed server cleanup must require explicit Stop retry before another session.
6. Record, stop, play, pause, Stop playback and replay. Verify elapsed time and automatic 120-second stop. Background while recording; confirm microphone privacy indicator goes off. Interrupted recordings may not be retained as the latest playable clip.
7. Test voice/Stop speech/replay at every speed and in both languages. Test an unavailable French voice. Speech must not overlap playback/recording.
8. Add/edit/cancel/delete local drafts, confirm/cancel clear-all, restart to verify persistence. No draft or recording should appear as an AI answer.
9. Generate a dashboard code, preview on phone, cancel once, then explicitly approve another. Revoke access while browser video plays; it must stop.

## Browser acceptance checklist

1. Check 320/360/412/768/1024/1440px layouts, zoom, keyboard focus, skip link, screen-reader announcements and no page-level horizontal overflow.
2. Open each hash route directly; test Back/Forward, refresh, language persistence and blocked localStorage. Refresh must not retain bearer credentials.
3. Test backend online/offline before pairing and after pairing. Confirm no fake phone/session counts. Restart backend and re-pair after expiry.
4. Generate/copy code, block clipboard, expire code, approve at expiry boundary and generate again. Approval must come from the phone/server, never from code generation.
5. Test no publisher, one publisher, multiple publishers, phone Stop, new session, received-video LIVE, playback blocked, fullscreen and manual retry. Navigate between pages and confirm a single viewer.
6. Disable network temporarily; restore it. Revoke one phone while discovery is slow. Test expired/wrong-role credentials. No unauthorized media may remain visible.
7. Refresh/close the browser during ICE gathering and after connection. Confirm local tracks/peer close and best-effort viewer deletion.

## Remaining work and acceptance status

Ready for browser/Samsung **acceptance testing**, subject to the documented dependency and lint findings; not a claim of completed native/browser acceptance. Phase 4 should resolve SDK patch compatibility on a separate tested build, run both manual checklists, verify device-specific interruptions and camera switching, and integrate AI only after contracts exist. Production hardening (durable backend identity/state, deployment CORS and cross-network STUN/TURN) remains outside this frontend phase.

## Changed files

Added: `web/src/services/navigation.ts`, `web/src/services/health.ts`, `mobile/src/services/cameraControl.ts`, `tests/web-phase3.test.mjs`, this report.

Modified dashboard: `web/src/App.tsx`, `web/src/App.css`, `web/src/components/Sidebar.tsx`, `web/src/components/Topbar.tsx`, `web/src/components/DeviceLinking.tsx`, `web/src/pages/DashboardPage.tsx`, `web/src/pages/LiveSessionPage.tsx`, `web/src/pages/SettingsPage.tsx`, `web/src/services/viewer.ts`.

Modified mobile: `mobile/src/components/CameraPreview.tsx`, `mobile/src/components/LocalTools.tsx`, `mobile/src/hooks/useAssistantSession.ts`, `mobile/src/hooks/useLocalAudio.ts`, `mobile/src/hooks/useQuestions.ts`, `mobile/src/services/speechService.ts`, `mobile/src/services/webrtcService.ts`, `mobile/src/state/AssistantProvider.tsx`, `mobile/src/screens/SettingsScreen.tsx`.

Modified tests: `tests/client-integration.test.mjs`, `tests/frontend-v2.test.mjs`, `tests/mobile-phase2.test.mjs`. No tests removed. The pre-existing backend compatibility diff belongs to the user and was not edited.
