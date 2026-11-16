# Walklin Frontend V2 — implementation and verification

Date: November 13, 2026. Branch: `mario/frontend-v2`. The initial working tree was clean. No commit, push, merge, branch switch, backend edit, AI Engine edit, database edit, dependency installation, or package-version change was made.

## Audit and implementation plan

The repository contains `mobile/`, `web/`, `backend/`, `contracts/`, `dashboard/`, `docs/`, `multimedia/`, `scripts/`, and `tests/`. Actual mobile entry: `mobile/index.ts` → `App.tsx` → `src/navigation/AppNavigator.tsx`. Actual browser entry: `web/index.html` → `src/main.tsx` → `App.tsx`. `dashboard/` is not the browser application.

Mobile declares Expo ~58.0.21, React 19.3.0, React Native 0.88.1, TypeScript ~6.0.3, existing native WebRTC, Expo camera/audio/speech, and AsyncStorage. Web declares React/React DOM ^19.3.1, Vite ^8.3.6, TypeScript ~6.0.3, and ESLint ^10.14.0. The production build actually ran Vite 8.3.7. No routing or component dependency was added.

The mobile custom navigator, dashboard, settings, question history, TTS, local recording, camera permissions, publisher session creation/end and WebRTC negotiation were inspected. The existing navigator is preserved under the user's instruction to preserve architecture/configuration; no Expo Router migration was attempted. Settings previously unmounted Dashboard, losing phone pairing and stopping its session. Dashboard now stays mounted during Settings navigation. Background/unmount media cleanup remains in place.

Both clients already used the requested dark palette and English/French labels. Mobile keeps its bearer token in component memory. Web keeps its dashboard bearer token in App state; only language preference uses browser storage. Pairing remains a six-digit `/pairing/exchange` request with the correct client role. New approval codes are eight digits and come only from the backend.

The existing web viewer owns receive-only video, empty ICE-server configuration, non-trickle ICE gathering, session validation, SDP exchange, track rendering, failure timers, peer cleanup and server viewer release. These are retained. Existing tests use Node's test runner, injected native/browser services and a lightweight component hook harness. Existing lint/build tooling was reused.

The phase plan followed was: audit → typed contract/API clients → mobile preview/explicit approval/list/revoke → browser approval/discovery/viewer orchestration → cohesive UI/accessibility polish → mocked regression tests, lint, type checks and production bundles → diff review and this demonstration checklist.

## Implemented behavior

Mobile adds a full-screen Linked Dashboards management panel with sanitized numeric input, request preview, dashboard name, explicit warning that the name is self-declared, camera-access consent, deliberate approval, cancellation without approval, expiry, loading/error/empty/success states, approval dates and link status. Revocation requires a native confirmation and removes the row only after a confirmed 204 response. Failed revocation retains the row. Approval refreshes the list. Ref locks prevent duplicate submissions; generation/mount guards ignore late responses.

The mobile dashboard adds a real session timer, visible camera/microphone permission summaries, a restrained orb pulse using the native driver and system reduced-motion preference, a surfaced assistant-status card, better card spacing/contrast, wrapping device cards and bounded tablet layouts. Settings shares the bounded layout. Camera publishing, microphone recording, saved questions, TTS, language and speech-speed controls remain available. An authentication failure from link management releases the local camera and requires phone pairing again; this cannot guarantee remote session deletion after credentials have expired.

Web adds server-generated code display and expiry countdown, terminal approval states, serial approval polling, linked-phone lists, backend status and session/phone counts in Overview and Live Session, authorization-aware ready-session discovery, automatic connection for one ready session, and a selector for multiple ready sessions. Waiting sessions do not allocate viewers. Session removal, authorization removal, authentication loss, switching and unmount clean up the viewer. A fresh session connects automatically. Failed streams offer a deliberate retry, preventing endless reconnect loops. Polling errors use slower recovery; 429 uses a 15-second delay.

The camera layout is responsive, with a session timer, playback recovery, fullscreen request, pause/resume viewer controls, and a collapsed Advanced Diagnostics section. Diagnostics retains manual session/token inputs and adds selected-session, peer-state and on-demand browser inbound-video statistics. Statistics display only numeric bytes received, decoded frames, packet loss and jitter; credentials, SDP and raw diagnostic objects are not rendered. The previous timeline/conversation placeholders contained no connected data and were removed from Live Session to keep the monitor focused; mobile's actual saved question history remains available.

Manual diagnostics still uses the same authenticated viewer. It can deliberately request a manual session even when discovery is unavailable; it cannot supply alternative credentials or an alternative protocol. Backend authorization must enforce access. A successful discovery response that no longer authorizes that session closes manual viewing too. Automatic viewing never falls back to a guessed session or production mock.

Runtime guards reject malformed link/session/list/status/date responses. Status-specific English/French errors cover 400/401/403/404/409/422/429/503, with generic safe errors for network, timeout or malformed data. Structured backend error codes may be retained, but backend messages are never rendered because validation responses can echo credentials. No new token/code logging, browser token persistence, or URL credential transport was added.

The contract declarations are mirrored inside each independent frontend so Expo and Vite retain their existing project roots and configuration. Both are checked by their respective TypeScript builds. They should be updated together if the agreed contract changes.

## Endpoint coverage

All paths below are relative to `/api/v1`.

| Method | Path | Credential |
| --- | --- | --- |
| POST | `/dashboard/link-requests` | Dashboard bearer; `{}`; requires 201 |
| GET | `/dashboard/link-requests/{request_id}` | Dashboard bearer; every 3 seconds while pending |
| POST | `/mobile/dashboard-links/preview` | Mobile bearer; eight-digit code; requires 200 |
| POST | `/mobile/dashboard-links/approve` | Mobile bearer; explicit consent after preview; requires 201 |
| GET | `/mobile/dashboard-links` | Mobile bearer |
| DELETE | `/mobile/dashboard-links/{link_id}` | Mobile bearer; requires 204 |
| GET | `/dashboard/links` | Dashboard bearer |
| GET | `/dashboard/active-sessions` | Dashboard bearer; serial discovery every 3 seconds |

Discovery checks for active links before fetching sessions and intersects ready sessions with active link IDs. Polling schedules the next request after the previous cycle completes, so slow requests never overlap. Requests are bounded by the existing timeout mechanisms. Cleanup aborts browser requests and prevents stale updates. After approval, discovery detects the new authorization on its next cycle.

Existing `/pairing/exchange`, mobile `/sessions`, `/sessions/{id}/end`, browser `/sessions/{id}`, `/webrtc/offer`, and viewer DELETE calls remain. The SDP offer still sends `{session_id, role: 'viewer', type: 'offer', sdp}` with the dashboard token. No second viewer endpoint, signaling protocol, ICE configuration or token type was introduced.

## Exact source files created

- `mobile/src/components/LinkedDashboards.tsx`
- `mobile/src/services/dashboardLinks.ts`
- `mobile/src/services/linkContract.ts`
- `web/src/components/DeviceLinking.tsx`
- `web/src/services/dashboardLinks.ts`
- `web/src/services/linkContract.ts`
- `web/src/services/polling.ts`
- `tests/frontend-v2.test.mjs`
- `docs/frontend-v2-report.md`

## Exact existing files modified

- `mobile/src/components/ActionCard.tsx`
- `mobile/src/components/StatusCard.tsx`
- `mobile/src/navigation/AppNavigator.tsx`
- `mobile/src/screens/DashboardScreen.tsx`
- `mobile/src/screens/SettingsScreen.tsx`
- `mobile/src/services/walklinApi.ts`
- `web/src/App.css`
- `web/src/App.tsx`
- `web/src/components/Topbar.tsx`
- `web/src/constants/translations.ts`
- `web/src/pages/DashboardPage.tsx`
- `web/src/pages/LiveSessionPage.tsx`
- `web/src/services/api.ts`
- `web/src/services/viewer.ts`
- `tests/client-integration.test.mjs`

## Verification actually executed

From the repository root:

```powershell
node --test tests/client-integration.test.mjs tests/frontend-v2.test.mjs
node mobile/node_modules/typescript/bin/tsc --noEmit -p mobile
node web/node_modules/eslint/bin/eslint.js --config scripts/mobile-eslint.config.mjs mobile
```

From `web/`:

```powershell
npm.cmd run lint
npm.cmd run build
```

From `mobile/`:

```powershell
npx.cmd expo export --platform android --output-dir dist-v2
```

Initial V2 results before the audit fixes: 33 tests passed, zero failures; mobile TypeScript passed; existing focused mobile lint passed; web lint passed; web production TypeScript/Vite build passed; Android Metro/Hermes export passed. Updated audit-fix validation is recorded below. The mobile lint configuration is the repository's focused syntax/safety configuration, not a full Expo recommended preset. No APK, native installation, EAS submission, iOS build, browser screenshot/visual run, or physical-device streaming test was performed. Node reported the existing typeless-package warning for importing mobile TypeScript in tests; Metro reported NO_COLOR/FORCE_COLOR environment warnings. Neither failed validation.

The initial tests exercise selected client-side paths associated with the twenty acceptance scenarios using contract/API mocks, component handlers/effects and existing viewer peer doubles. This is not complete integrated execution of those scenarios: browser component tests substitute polling/viewer services, mobile contract tests substitute the request layer, and the lightweight hook harness does not reproduce real React scheduling or Strict Mode. The tests do not prove camera frames crossed a physical device or that backend authorization/revocation is implemented.

## Backend blockers and remaining limitations

At inspection, this checkout's `backend/app/main.py` registers health, pairing, sessions and WebRTC only. Searches found none of the eight new link/discovery endpoints. The existing `/webrtc/offer` viewer branch checks that the caller is a dashboard, but does not check a phone-to-dashboard link. Maher must implement those endpoints, enforce authorization on session/viewer access, and immediately close unauthorized peers on revocation. Unauthorized-dashboard isolation is **not verified or guaranteed by this backend checkout**. Frontend code cannot supply that security guarantee.

No production mock fallback was added. Expect real errors until these routes are available. Direct cross-origin browser requests also require backend CORS configuration; the existing Vite same-origin proxy is preserved for local development. Existing empty ICE-server lists mean the demonstrated configuration targets the same LAN; cross-network TURN/STUN is not added. Server restarts clear the existing in-memory authentication model; browser refresh loses its token. Mobile app restart similarly requires pairing again.

Permission indicators show the permission state last read by existing Expo hooks/audio checks; returning from an external Android Settings change may require reopening the app. Browser reduced-motion CSS and native orb preference handling are implemented but were not inspected on a physical accessibility-enabled device. Fullscreen/autoplay depend on browser support and user settings. Clock-based expiry assumes a reasonably correct device clock. Backend status reflects successful discovery requests, not a continuous independent health probe.

The app still has no connected AI answer, wake-word engine, speech recognition, stream audio or session-history API. Existing local recording and question storage are represented honestly. No simulated metrics, history or AI responses were added. No known failing frontend check remains; real transport, native UX and backend security still require the checklist below.

## Exact local start commands

Use separate PowerShell terminals. Keep existing environments and `.env.local` files. No credentials belong in public environment variables.

Backend, using the existing environment documented by this repository:

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin
& .\backend\.venv312\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port 8000
```

Use Maher's working environment if different. Do not use reload during the demo because it clears in-memory pairing. Configure `mobile/.env.local` with `EXPO_PUBLIC_API_BASE_URL=http://<current-laptop-WiFi-IPv4>:8000/api/v1`; do not overwrite an existing file without reviewing it.

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\mobile
npx.cmd expo start --dev-client --port 8081 --clear
```

Open the existing Android development build, which includes native WebRTC. Expo Go cannot run this project's native WebRTC publisher.

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\web
npm.cmd run dev -- --host 0.0.0.0
```

Open the Vite URL printed by the command. The default development proxy forwards `/api/v1` to `http://127.0.0.1:8000`; use existing `WALKLIN_BACKEND_PROXY_TARGET` configuration if the backend lives elsewhere. `VITE_API_BASE_URL` is optional for a separately hosted API and requires appropriate CORS. Restart Metro after changing mobile public environment configuration.

## Physical-phone acceptance checklist — pending, not passed

1. Obtain Maher's backend implementing all V1 endpoints and viewer link authorization. Start it once, without reload, with phone/laptop on the same non-isolated Wi-Fi.
2. Start Vite and Metro using the commands above. Open the Android development build.
3. On browser Dashboard, pair using the server's current six-digit code. Confirm the browser paired status.
4. Pair the phone separately using the next/current server code. Confirm phone connectivity.
5. Open browser Live Session and generate an eight-digit approval code. Confirm countdown decreases and no phone is yet authorized.
6. On phone, open Linked Dashboards. Enter the eight-digit code and select Preview request.
7. Confirm the browser label, unverified-identity warning and live-camera consent text are shown. Confirm preview alone creates no authorization.
8. Cancel. Confirm the browser stays pending. Enter and preview again, then deliberately approve.
9. Confirm success and the link's date/status on the phone. Within a discovery cycle, confirm the browser shows the authorized phone and zero active streams.
10. Start the assistant on the phone, granting camera permission. Confirm the real camera preview and session timer.
11. Confirm the browser discovers the session and automatically negotiates. Move the phone and personally observe moving live frames; a successful SDP/ICE state alone is insufficient.
12. Test fullscreen and manual playback recovery where browser policy requires a click. Confirm the UI reports video playback truthfully.
13. Stop the assistant. Confirm camera resources release, the browser viewer closes, and the dashboard waits.
14. Start a fresh session. Confirm its different session ID is discovered and playback reconnects automatically without manual ID entry.
15. If two authorized publishers are available, confirm the selector appears and switching closes the previous peer. Confirm a waiting publisher never auto-connects.
16. Interrupt phone Wi-Fi briefly. Observe bounded recovery; for sustained failure, restore Wi-Fi and use explicit retry or Stop/Start. Confirm no aggressive repeated offers or duplicate viewers.
17. While viewing, revoke the dashboard on the phone and confirm. Confirm server-side immediate viewer termination and frontend authorization-required state on the next discovery cycle.
18. Try the old session ID using Advanced Diagnostics and the revoked dashboard token. The backend must reject it. Pair another browser without approving it and verify it also cannot view that session.
19. Exercise expired/invalid codes, a controlled 429, server restart and expired credentials. Confirm safe errors, expiry handling, re-pairing requirements and no retained live camera after mobile authentication loss.
20. Repeat the flow in French, with reduced motion and larger system text, on a narrow browser viewport. Confirm phone Settings round trips retain pairing. Refresh the browser and confirm pairing is required again.

Use only dedicated test credentials for diagnostics. Do not capture approval codes/tokens in recordings, screenshots, shared URLs or reports.

## Git scope and references

The work remains uncommitted on `mario/frontend-v2`. Final diff checks cover only the frontend files, frontend tests and this document. Backend, multimedia, AI/database files and package manifests/lockfiles are unchanged. Production web output is ignored by the existing repository rules; temporary Android export output is removed after verification.

Implementation references consulted: [Expo SDK 58](https://docs.expo.dev/versions/v58.0.0/), [Expo SDK 58 audio](https://docs.expo.dev/versions/v58.0.0/sdk/audio/), [React Native core components](https://reactnative.dev/docs/components-and-apis), and [React Native accessibility preferences](https://reactnative.dev/docs/accessibilityinfo). Material Design dialog guidance was attempted, but its page required JavaScript and supplied no readable design guidance. The design uses the existing Walklin palette, original composition, clear security consent and established accessible interaction patterns; no proprietary assets were copied.

## Audit fixes and current integration readiness

All eight requested frontend findings are addressed. The backend integration blocker remains open and is outside frontend ownership. Existing uncommitted V2 changes were preserved on `mario/frontend-v2`; no commit, push, merge, branch switch, dependency change or backend edit was performed.

| Finding | Resolution | New regression coverage |
| --- | --- | --- |
| Mobile Stop returns 401 and keeps retrying an expired session | Invalidate the token and pending operation generation, release local camera/peer, clear the unusable session reference, restore Start/re-pairing and display an explicit remote-cleanup-unconfirmed notice. Successful re-pairing clears the notice. Other termination failures still retain Stop retry. The same handling covers background termination and link-management authentication loss. | Stop 401 releases tracks/peer, shows the warning, opens pairing on Start, makes no duplicate session/end request and clears the warning after pairing. Existing offline Stop-retry test remains. |
| Numeric approval code accepted as a string | Both contract copies require a real eight-digit string. Creation and status responses have separate TypeScript types. Parsers return validated fields only, so extra status fields cannot overwrite a previously validated code. | Both parsers reject numbers, null/undefined, arrays, objects, wrong lengths and non-digits; preserve leading zeroes; reject invalid lifetimes/link IDs; accept minimal status responses and optional link_id. |
| Revocation waits for active-session discovery | Apply links immediately after the authenticated link response. Close the known unauthorized viewer and clear its video immediately, before awaiting sessions for another linked phone. Mounted/aborted checks still protect later responses. | Revoke the current link while another phone remains linked and its session request is unresolved; assert immediate closure, then unmount and prove a late session response cannot reopen a viewer. |
| Web language change renegotiates WebRTC | Viewer ownership depends on target/token/retry, not language. Store error kinds/causes and localize during render; discovery error localization also no longer restarts polling. | Toggle English/French without allocating or closing a peer; verify current state and subsequent error translations. |
| Mobile voice settings are captured at session start | Connection and Stop announcements read current language/voice preferences. AppNavigator already passes the updated settings to the preserved Dashboard, so no further navigator change was necessary. | Verify the navigator forwards changed settings to the retained Dashboard subtree. Disable voice before connection: no announcement. Re-enable in French: subsequent connection announcement is French and the peer is retained. Disable voice/change language while Stop is awaiting its response: no stale announcement. |
| Diagnostics token entry authenticates every keystroke | Password input is an independent memory-only draft. Apply dashboard token explicitly commits the token and clears draft/manual selection. | Multiple edits cause no token change, discovery call or peer closure; one Apply commits the completed token and begins the new authenticated scope. |
| Approval completed near expiry is missed | Hide the code at local expiry, stop the pending loop and perform one final authoritative GET with a five-second abort bound. An approved terminal result wins. A pending result cannot revive the code or polling. Timeouts/errors explain that final approval is unconfirmed. Cleanup and generation guards reject late results. | Approval at the deadline; five-second timeout; late approved result ignored after timeout; pending/expired/cancelled/error terminal handling; unmount cancellation; regeneration prevents an old response from changing the new request. |
| French viewer badges show raw peer states | The main badge maps transport states to English/French labels; diagnostics retains raw WebRTC values. | Verify localized connecting/connected/disconnected/failed badges and error messages, and raw `WebRTC: failed` in diagnostics. |

The regression pass modifies exactly these eight files relative to the audited working tree:

- `mobile/src/screens/DashboardScreen.tsx`
- `mobile/src/services/linkContract.ts`
- `web/src/pages/LiveSessionPage.tsx`
- `web/src/components/DeviceLinking.tsx`
- `web/src/services/linkContract.ts`
- `tests/client-integration.test.mjs`
- `tests/frontend-v2.test.mjs`
- `docs/frontend-v2-report.md`

No change to `web/src/services/viewer.ts` or the publisher streaming service was needed for this fix pass. The existing SDP/ICE protocol and V1 request payloads remain intact.

### Status-response contract clarification for Maher

The GET link-request parser accepts `request_id`, `status` and `expires_at`, plus a validated optional `link_id` (non-empty string or null). GET status responses do not need `approval_code` or `expires_in_seconds`; those belong to the POST creation response. No missing field is synthesized, and a response need not echo the approval code. Unknown extra fields are omitted from the parsed object.

Maher still needs to confirm whether `link_id` is mandatory when approved and whether pending/expired/cancelled responses omit it or return null. It remains optional until that is agreed. Shared real response fixtures and real authorization/revocation tests are still required; the client does not invent a link ID or infer approval from an empty field.

### Verification of audit fixes

The suite now contains **45 tests: all 45 pass**, including 12 new regression tests. Mobile TypeScript, web application TypeScript, Vite-configuration TypeScript, focused mobile lint and web lint pass. The web production build and Android Metro/Hermes JavaScript export pass with the existing toolchain. `git diff --check` passes. Backend, multimedia, contracts, manifests and lockfiles have no tracked diff. The branch remains `mario/frontend-v2`, with the original 15 modified and nine untracked source/documentation files; all work is uncommitted. Temporary Android export output is removed after checking it.

Audit-fix commands (repository root except where specified):

```powershell
node --test tests/client-integration.test.mjs tests/frontend-v2.test.mjs
node mobile/node_modules/typescript/bin/tsc --noEmit --incremental false -p mobile
node web/node_modules/typescript/bin/tsc --noEmit --incremental false -p web/tsconfig.app.json
node web/node_modules/typescript/bin/tsc --noEmit --incremental false -p web/tsconfig.node.json
node web/node_modules/eslint/bin/eslint.js --config scripts/mobile-eslint.config.mjs mobile --no-cache
git diff --check
```

In `web/`: `npm.cmd run lint -- --no-cache` and `npm.cmd run build`.
In `mobile/`: `npx.cmd expo export --platform android --output-dir dist-audit-fixes`.

The first verification run exposed the old expiry fixture returning approved while expecting expired; it now explicitly returns expired for that case. A new pending-final-response regression also exposed that an echoed future expiry could restart polling; the implementation now prevents that revival. These failures were corrected, not skipped or hidden.

No remaining defect from the eight requested frontend findings is known after these checks. Real React/browser/native scheduling, autoplay/fullscreen, accessibility, physical media transport and backend authorization still require integration testing. Local camera cleanup after 401 is confirmed by mocks; remote session deletion is explicitly unconfirmed when authentication prevents it. The frontend is ready for controlled integration with Maher's V1 backend, but not certified for a physical demonstration or security sign-off until the pending checklist passes.
