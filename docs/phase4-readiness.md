# Walklin V3 — Phase 4 preparation

Date: 14 November 2026. Branch: `mario/frontend-v2`. Starting commit: `19800a0`.

## Executive summary and readiness

Prepared the frontend for future AI integration while preserving the Phase 2/3 interfaces, public backend contracts, secure approval and video streaming. Mobile ESLint is now reproducible and clean; all five Expo recommendations were aligned within SDK 58. Actual frontend defects in session cleanup, stale callbacks, request cancellation, health probing, speech and browser restoration were addressed. No Application Backend or AI Engine code was changed and no AI endpoint, answer history or simulated inference was added.

The user's prior manual confirmation—dashboard connectivity, phone approval, Samsung-to-Chrome video and camera switching—is recorded as **user-reported Phase 3 verification**, not native testing performed by this agent. The updated native dependency set still needs a rebuilt development APK and the checklist below. Preparation is complete when the final automated checks recorded here pass; real AI integration remains blocked by Maher's contracts and implementation.

## Architecture reviewed

- Mobile: Expo Router routes under `src/app`, root `AssistantProvider` with one `useAssistantSession` owner, separate preferences, health and local-question hooks; Expo audio/speech and native WebRTC services.
- Web: React state, hash navigation and in-memory browser bearer; independent backend health; serial authorization/discovery polling; single peer/viewer owner with abort and cleanup fences. Page navigation preserves the mounted viewer.
- Backend (read-only): pairing and role-bound bearer auth; owning-mobile sessions; explicit preview/approval; dashboard discovery and revocation; non-trickle video negotiation and authorized stats/viewer teardown. Internal sampled frame/multimedia protocols are not public inference contracts.
- Documentation: Phase 2/3 reports, mobile/web integration and multimedia adapter documentation; manifests, locks, Expo configuration, API clients and current tests. See [the API contract discussion](ai-integration-contract.md) for the precise existing-route inventory and missing capabilities.

## Mobile lint findings and fixes

Baseline command: `npx.cmd expo lint --no-cache` from `mobile`, with the SDK 58 Expo ESLint configuration. It reproduced the Phase 3 **9 errors and 7 warnings**. All errors existed at the starting commit. No lint rule was disabled and no assertion removed. Locations below refer to the original files at `19800a0`.

| Original location | Rule and issue | Safe fix |
| --- | --- | --- |
| `src/components/LinkedDashboards.tsx:72` | `react-hooks/set-state-in-effect`: immediate focus reset triggers a cascading render | Defer the focus refresh into a guarded microtask; cancel stale generations/unmounts before resetting or fetching |
| `src/components/LinkedDashboards.tsx:83,90,106,115` | Four `react-hooks/refs` reports: render-time button helper carries ref-owning event closures through a plain function call | Extract a small stateless `LinkButton` component; refs remain in event/effect work and the same Pressable labels, disabled states and confirmation flow remain |
| `src/hooks/useAssistantSession.ts:269` | `react-hooks/set-state-in-effect`: session clock resets/updates synchronously in an effect | Store a ticking clock; derive duration from current session, returning zero when absent |
| `src/hooks/useAssistantSession.ts:286` (two reports) | `react-hooks/refs`: return a camera ref's value for rendering | Mirror the actual captured stream in React state, while retaining the ref for resource ownership/cleanup |
| `src/hooks/usePreferences.ts:28` | `react-hooks/immutability`: mutate a queue object held in state | Use a ref for the serialized write promise; preserve hydration and write ordering |

The seven baseline warnings were missing dependencies in linked-dashboard/session/audio effects, two unused catch parameters and a misplaced service import. Callbacks/dependencies are now explicit, unused bindings removed and imports reordered. Final full mobile lint: **0 errors, 0 warnings**. `mobile/eslint.config.js` extends Expo's configuration, with build/cache directory ignores only. Required dev tooling (`eslint`, `eslint-config-expo`) and `lint`/`typecheck` scripts are tracked so the check works after a clean install.

## Expo dependency review

Online baseline `npx.cmd expo install --check` reported the five recommendations below. These were supported-version drift, not proof of a demonstrated Samsung failure. SDK major remains **58**; no SDK-major, React, React Native, WebRTC or WebRTC config-plugin upgrade was made.

| Package | Starting installed version | Recommended and final installed version | Evaluation |
| --- | --- | --- | --- |
| `expo` | 58.0.22 | 58.0.25 | SDK 58 patch alignment; stays on `~58.0.25` |
| `expo-audio` | 58.0.11 | 58.0.12 | Same-SDK patch; published changes fix native iOS AudioStream resource/format handling; recording/player API use unchanged |
| `expo-dev-client` | 58.0.18 | 58.0.20 | Same-SDK launcher/development-client updates; requires rebuilt development client |
| `expo-speech` | 58.0.3 | 58.0.4 | Same-SDK patch; installed changelog records iOS SwiftPM packaging; speech API unchanged |
| `react-native-safe-area-context` | 5.10.1 | 5.11.1 | SDK-recommended native minor update; current SafeAreaProvider/View APIs retained; verify insets/font sizes/navigation on device |

Installed/locked React remains 19.3.0, React Native 0.88.1, `react-native-webrtc` 155.0.1 and its config plugin 15.0.2. Peer constraints are compatible; the plugin declares Expo >=56. There is no new native module, native project directory or app configuration change. `package.json` and lockfile agree. The lockfile also records necessary Expo transitive updates and the lint dev-tool dependency tree.

Final online dependency check: **Dependencies are up to date**. Native compatibility is still subject to a device build/run; TypeScript and JavaScript bundling do not prove native ABI or lens behavior. See [Expo SDK 58 reference](https://docs.expo.dev/versions/v58.0.0/), [Audio changelog](https://github.com/expo/expo/blob/sdk-58/packages/expo-audio/CHANGELOG.md), [development-client changelog](https://github.com/expo/expo/blob/sdk-58/packages/expo-dev-client/CHANGELOG.md), and [development builds](https://docs.expo.dev/develop/development-builds/introduction/). The installed `expo-speech/CHANGELOG.md` was also inspected because the fetched branch copy lagged its 58.0.4 entry.

**A new EAS Android development APK is required to validate the updated native dependency set.** JavaScript changes alone can reload in the old client, but that is not validation of these updated native modules. No EAS build, install, emulator or physical-device test was performed. Use the existing development profile; do not use Expo Go for native WebRTC.

## Implemented preparation and reliability fixes

### Separate presentation from unimplemented AI operations

`OperationFeedback` is an **unmounted**, stateless presentation component. Its idle/waiting/processing/completed/failed/cancelled states are local UI vocabulary, not server enums. It accepts caller-supplied messages and optional text/actions, supports English/French, selectable untruncated text, accessible progress/error announcements, retry/cancel and read/stop callbacks. It has no API calls, timers, inference fixtures or automatic success. It remains absent from live screens until a real approved contract exists. A future authorized adapter must supply actual state/content and manage media/speech conflicts.

Local questions retain their existing persisted shape, creation timestamps and explicit local-draft labeling. Saving is not submission. No new submitted-question/AI-answer schema or fake history exists. Existing `Notice`, `Card` and speech services remain reusable; no speculative service framework was introduced.

### Cancellation, health and speech

- `apiRequest` now forwards caller cancellation into its owned timeout controller, skips pre-aborted requests, checks cancellation after body reads, removes listeners and distinguishes `RequestCancelledError` from timeout. URLs/payloads/auth remain unchanged. This is client cancellation only, not server-job cancellation.
- Health probes abort when backgrounded/unmounted; late cancelled results cannot turn a restored screen online. A foreground return during an aborted in-flight probe triggers a fresh probe once the old owner settles. Serial behavior remains intact.
- Long real text is split below the native speech input limit, preferably at word boundaries and without breaking surrogate pairs. Chunks keep the selected language/voice/rate and advance only on real completion. Stop, native interruption and native errors fence remaining chunks. Replay keeps the original full text. A late Stop promise cannot mark a newer utterance idle.

### Sessions, authorization and browser lifecycle

- Cleanup/auth callbacks are stable, so dependency-correct effects do not tear down publishing on language/settings rerenders.
- Peer callbacks must still own the current peer; a late callback from an old session cannot fail a replacement publisher.
- Unexpected camera-track end closes local publishing, clears preview state and retains the owning session for explicit Stop.
- If backgrounding wins while session creation is in flight and compensating termination fails, the mounted app retains the returned session/token for Stop retry instead of silently allowing another session.
- A pending linked-dashboard request now reconciles using the newest token/refresh callback after releasing its lock. The deferred focus request never starts after immediate unmount. Explicit preview/approval/revocation and duplicate-action locks remain.
- Browser `pagehide` clears media/LIVE state and closes its viewer. A persisted `pageshow` re-enters the existing viewer setup, which performs normal session authorization. Listeners and old peers are cleaned up; ordinary in-app page changes retain their previous behavior.

## Automated verification

Final results are recorded after implementation; the last additions cover native speech interruption and stale revocation confirmation.

| Working directory | Exact command | Result |
| --- | --- | --- |
| Repository root | `node --test tests/*.test.mjs` | 79 frontend tests passed, 0 failed (65 baseline + 14 added) |
| `mobile` | `npx.cmd expo lint --no-cache` | Passed; 0 errors, 0 warnings |
| `mobile` | `npx.cmd tsc --noEmit` | Passed |
| `mobile` | `npx.cmd expo install --check` | Passed online; dependencies up to date |
| `web` | `npm.cmd run build` | Passed TypeScript project build and Vite production bundle |
| `web` | `npm.cmd run lint` | Passed |
| Repository root | `$env:PYTHONPATH='backend'; .\backend\.venv312\Scripts\python.exe -m pytest backend/tests tests/backend_compatibility.py -q -p no:cacheprovider` | 40 passed (34 backend + 6 compatibility) |
| `mobile` | `$env:EXPO_OFFLINE='1'; npx.cmd expo export --platform android --output-dir .expo/phase4-export` | Passed Android Metro/Hermes export, 1,222 modules; this is not an APK build |
| Repository root | `git diff --check` | Passed |

The initial full lint reproduced the documented baseline errors; intermediate test failures during implementation were corrected without removing assertions. Online Expo commands initially failed under restricted network execution and were rerun with approved network access. The latest install reported nine moderate npm advisories and deprecated ESLint 9 maintenance warnings; no blind `audit fix --force`, unrelated major upgrade or rule suppression was used. Those advisory/toolchain issues remain separate follow-up technical debt, not a claimed runtime vulnerability assessment. Node's existing module-type warning and Metro color-environment warnings are non-failing diagnostics.

Tests use native/browser doubles and actual client handlers/services. They do not call a missing AI endpoint. Added checks cover cancellation/timeout/body-read races, stale peer events, unexpected track end, late session cleanup failure, newest-token refresh, unmount, browser cache restoration, speech chunking/replay/Stop/interruption, health cancellation and inactive bilingual presentation. Existing camera switching, authorization, revocation, preferences and local-history regression tests remain.

## Security/WebRTC compatibility and remaining risks

No public route, request/response contract, ownership rule, SDP payload or ICE configuration changed. Mobile remains the only publisher/session owner; dashboards still require their own bearer and explicit phone approval. Tokens remain in memory, not persisted in preferences/drafts, URLs or logs. Revocation and expired-token behavior retain existing regression coverage. Viewer restoration never grants access itself.

Known limits: same-LAN ICE with no STUN/TURN; in-memory server identity/session state; backend unavailable during teardown can prevent confirmed remote cleanup. An ambiguous timed-out session-creation mutation without a returned ID cannot be safely recovered through a nonexistent endpoint; Maher must define idempotency/reconciliation if needed. HTTP cancellation does not cancel server computation. Local recordings are memory-referenced temporary clips, not durable uploads; native interruption/inset/audio/camera changes require device checks. No real AI, frame-upload, job cancellation or result-retention contract exists. The presentation component deliberately does not solve those backend decisions.

## Files changed

Added:

- `mobile/eslint.config.js`
- `mobile/src/components/OperationFeedback.tsx`
- `docs/ai-integration-contract.md`
- `docs/phase4-readiness.md`

Modified:

- `mobile/package.json`, `mobile/package-lock.json`
- `mobile/src/components/LinkedDashboards.tsx`
- `mobile/src/hooks/useAssistantSession.ts`, `mobile/src/hooks/useBackendHealth.ts`, `mobile/src/hooks/useLocalAudio.ts`, `mobile/src/hooks/usePreferences.ts`
- `mobile/src/services/speechService.ts`, `mobile/src/services/walklinApi.ts`, `mobile/src/services/webrtcService.ts`
- `web/src/pages/LiveSessionPage.tsx`
- `tests/client-integration.test.mjs`, `tests/frontend-v2.test.mjs`, `tests/mobile-phase2.test.mjs`

No backend source, app configuration, native project or unrelated file was changed. The existing user modification in `tests/backend_compatibility.py` is preserved, SHA256 `8205191B4160E8C977C1DA4505C6B3710F036F99DCE9A932C255CDBCE4336AFD`. Existing untracked `test-results.txt` is preserved, SHA256 `368E547022055F08CEA9B97221EE344AA8C2CA281FBACAC166D09911EA2DAEEA`. Generated export/cache files stay under ignored `.expo`. No commit, push, merge or PR was made.

## Exact Windows manual verification

First synchronize dependencies on a clean checkout using `npm.cmd ci` in `mobile` and `web`. Preserve existing `.env.local` files and do not place credentials in them. Use separate PowerShell terminals:

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin
.\backend\.venv312\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port 8000
```

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\mobile
npx.cmd eas-cli@latest build --profile development --platform android
# Install the resulting development APK on Samsung, then:
npx.cmd expo start --dev-client --port 8081 --clear
```

```powershell
Set-Location C:\Users\user\Documents\GitHub\walklin\web
npm.cmd run dev -- --host 0.0.0.0
```

Use the current laptop Wi-Fi IPv4 for the existing `EXPO_PUBLIC_API_BASE_URL` setting (ending `/api/v1`); keep phone/backend/Chrome reachable on the same LAN. Verify `/api/v1/health` on the phone, allow the private-LAN firewall rules if needed, and use fresh pairing codes printed by the existing backend workflow. Avoid backend auto-reload during acceptance because it invalidates in-memory credentials.

1. **Build/launch:** install the new development APK. Open all tabs with normal/large fonts and gesture/three-button navigation. Confirm safe areas, keyboard behavior, TalkBack and OS reduced motion in English/French.
2. **Pair/stream:** pair phone and browser separately with fresh six-digit codes. Generate the browser eight-digit link code, preview on phone, cancel once, then generate/preview/explicitly approve. Start streaming; verify moving Chrome frames and rear/front/rear switching on the same session.
3. **Session lifecycle:** rapid Start/Stop taps; Start → Stop → Start; switch tabs/language/voice preferences during a live stream. The same peer should survive navigation/settings changes; Stop clears preview and the camera indicator. Repeat after Wi-Fi loss/restoration.
4. **Interruptions:** background during startup and while active; deny/recover camera/microphone via Android Settings; interrupt camera access. Local capture must stop. If server termination fails, retry Stop before starting again. Confirm permission badges refresh.
5. **Authorization:** revoke while Chrome plays; confirm playback ends and access does not return on retry/refresh. Restart backend to invalidate tokens; require fresh pairing and phone approval. Do not reuse another owner's session or viewer ID.
6. **Browser lifecycle:** test browser Back/Forward to another document with page cache, restore and confirm one authorized viewer reconnects; test plain refresh, failure/retry and multiple-session selection. In-app hash navigation should preserve its existing viewer behavior.
7. **Local tools:** record/stop/play/Stop playback, reach the 120s limit, background during recording and verify Android's microphone indicator goes off. Test voice/speed/Stop/replay in both languages and unavailable-voice feedback; no overlapping speech/recording/playback.
8. **Drafts:** add/edit/cancel/delete and confirmed clear; restart to verify persistence. Verify storage failures preserve history. Saving never submits to AI; no result/progress card should appear in current screens.
9. **Future integration testing only:** after an approved adapter exists, exercise long text, empty results, cancel/timeout/retry, session replacement, token expiry and revocation. `OperationFeedback` can be rendered in a test harness now, but no production AI operation is enabled by this preparation.

## Next steps with Maher

Share [ai-integration-contract.md](ai-integration-contract.md). Agree on first capability, client permissions, frame source, formats/languages, transport, concrete schemas, deadlines, retry/idempotency, cancellation, retention and session-end/revocation semantics. Obtain OpenAPI and sanitized real examples/test cases. Then implement one Application Backend adapter at a time, gate real UI actions on availability, correlate request/session identity, and add integration/security tests before enabling results or answer speech. Keep the private AI Engine behind the Application Backend.
