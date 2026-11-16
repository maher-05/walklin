# Walklin V3 — diagnostics and stabilization

Date: 14 November 2026. Branch: `mario/frontend-v2`. Latest commit: `19800a0`.
The uncommitted Phase 4 preparation was present before this pass and has been preserved.

## Findings and fixes

### The reported 36 VS Code problems

**No on-disk TypeScript or ESLint errors reproduce.** The live Problems panel/screenshot diagnostic messages were not available in this session, so the exact cause of all 36 entries cannot honestly be assigned. They are not 36 verified source errors, and this report does not claim the panel was cleared automatically.

Evidence:

- Mobile's actual TypeScript 6.0.3 compiler checks 38 project files, including `src/components/LocalTools.tsx`. Both total project diagnostics and LocalTools diagnostics are zero.
- All five local imports in LocalTools resolve under `mobile/tsconfig.json`: `../state/AssistantProvider`, `./ui`, `../constants/copy`, `../constants/colors`, `../services/speechService`. The provider exports `useWalklin`, and the UI module exports the referenced controls/styles.
- Expo's inherited config provides `react-jsx`, `module: preserve`, bundler module resolution, the `react-native` custom condition, strict checking and dependency exclusions. No source-path or JSX workaround is required.
- Full mobile lint and web lint report zero errors/warnings. The web TypeScript project build and Vite build pass.
- The available VS Code TypeScript startup log points at its bundled TypeScript. Inspection of that installation reports **6.0.3**, matching both frontend compiler packages. An outdated bundled TypeScript version is therefore **not an established root cause**.
- No existing workspace TypeScript/ESLint overrides were found in the inspected settings. VS Code can show diagnostics from unsaved buffers, another project, cached language-service state, or other extensions; none of those possibilities was confirmed as the source of the exact 36 entries.

Added `walklin.code-workspace`, a portable saved workspace that opens this checkout, offers the installed mobile TypeScript SDK (also 6.0.3), and explicitly sets ESLint working directories to `mobile` and `web`. This is editor configuration, not error suppression or a compiler setting change. `.vscode/` is ignored by the existing repository policy, so a saved workspace keeps this configuration reviewable without changing `.gitignore` or global editor preferences.

The nested lint directories follow the [VS Code ESLint monorepo guidance](https://github.com/microsoft/vscode-eslint#settings-options). Correct project-based compilation is described in the [VS Code TypeScript tutorial](https://code.visualstudio.com/docs/typescript/typescript-tutorial).

### Verified defects fixed this pass

1. **Stale local backend URL:** ignored `mobile/.env.local` referenced an address no longer assigned to this laptop. The old configured health URL timed out during an approved network check; the current LAN address returned HTTP 200 with `service: walklin-backend`, `status: ok`. Only the `EXPO_PUBLIC_API_BASE_URL` host was updated, preserving all other bytes/settings. The newly configured health URL was then verified successfully. The address is machine-local configuration, not a new source-code constant; it can change again when switching networks.
2. **Damaged French clipboard messages:** `web/src/components/DeviceLinking.tsx` contained `S?lectionnez` and `copi?`. Restored `Sélectionnez` and `copié`. No linking/polling/auth behavior changed.

No missing import, missing export, duplicate declaration, JSX/React Native type failure or dependency mismatch was verified. LocalTools was not rewritten, and no `any`, `@ts-ignore` or disabled lint rule was introduced.

## Port 8000 and pairing

Read-only checks found `0.0.0.0:8000` listening under **PID 8356**, identified as `python.exe`. The service at both loopback and the current LAN address responds:

```json
{"service":"walklin-backend","status":"ok","version":"0.1.0"}
```

The occupied port is the existing healthy Walklin backend. Windows error 10048 is expected when another instance tries to bind the same address. No process was killed and no duplicate backend was started.

Use the original backend terminal's most recently printed **six-digit** pairing code. It is single-use and valid for ten minutes. A successful exchange rotates and prints the next code, so phone and browser must use separate fresh codes. The browser's **eight-digit** phone-approval code is generated through the existing dashboard linking page and requires explicit phone preview/approval; it does not replace server pairing.

There is no existing public endpoint that displays/regenerates an expired server pairing code. If the last printed code is expired and no exchange can succeed, the supported recovery is a **deliberate manual restart of the original backend**, when ready to interrupt testing. This clears in-memory tokens, links and sessions; pair and approve again afterward. Do not start a second backend and do not kill PID 8356 merely to free a healthy port. No code/token was retrieved, generated, guessed or logged by this diagnostic pass.

## Expo, Metro and Android

- SDK remains Expo **58.0.25**. Online `expo install --check` reports dependencies up to date. No manifest, lockfile, native dependency, `app.json`, EAS profile or native project changed in this pass.
- Expo Router uses `src/app`; `index.ts` imports `expo-router/entry`, and the root layout owns one AssistantProvider. No custom Metro configuration is present; the successful export validates the default Expo/Router resolution.
- `expo-dev-client` and the existing internal development EAS profile remain configured. Native WebRTC and its config plugin remain unchanged.
- Android camera/microphone permissions remain declared; current permission-denial/recovery paths remain regression-tested with native doubles.
- `.env.local` loads `EXPO_PUBLIC_API_BASE_URL` with a valid HTTP URL, port 8000 and `/api/v1` prefix, without credentials/query data. The fixed URL now reaches the live backend from this laptop. Samsung reachability must still be checked on the phone.
- Port **8082**, PID **50760**, responded to Metro's `/status` probe. Port **8081**, PID **12936**, is also occupied, but its `/status` probe did not return within five seconds. That timeout alone does not establish a broken or stale process; neither process was stopped. Continue using the existing 8082 Metro instance.
- The user reports the updated development APK built and opened on Samsung. This is user-reported verification, not device testing performed by the agent.

**No further Android APK rebuild is required for this pass's environment/text/editor changes**, assuming the installed updated APK was built from the current Phase 4 dependency set. Reload JavaScript after the environment change. An earlier Phase 4 report required a native rebuild because dependencies changed then; the user now reports doing that build. No EAS cloud build was triggered here.

## Verification results

| Directory | Exact command/check | Result |
| --- | --- | --- |
| `mobile` | `npm.cmd run typecheck` | Passed (`tsc --noEmit`) |
| `mobile` | `npm.cmd run lint -- --no-cache` | Passed; zero errors/warnings |
| `web` | `npm.cmd run build` | Passed TypeScript project compilation and Vite production build; rerun after the French text fix |
| `web` | `npm.cmd run lint` | Passed; rerun after the text fix |
| `mobile` | `npx.cmd expo install --check` | Passed online; dependencies up to date |
| Repository root | `node --test tests/*.test.mjs` | **79 passed, 0 failed**; rerun after fixes |
| Repository root | `$env:PYTHONPATH='backend'; .\backend\.venv312\Scripts\python.exe -m pytest backend/tests tests/backend_compatibility.py -q -p no:cacheprovider` | **40 passed, 0 failed** |
| `mobile` | `$env:EXPO_OFFLINE='1'; npx.cmd expo export --platform android --output-dir .expo/stabilization-export` | Passed; 1,222 modules, 26 assets, Android Hermes bundle. JavaScript export only, not an APK/native build |
| Repository root | Compiler API module resolution and full mobile program diagnostics | All LocalTools imports resolved; 38 project files; zero project/LocalTools diagnostics |
| Repository root | Saved-workspace JSON/SDK/lint-directory path checks | Passed |
| Repository root | `git diff --check` | Passed |

Regression coverage includes Start/Stop/Start, duplicate actions, camera switching, cleanup, stale callbacks, authorization/token expiry/revocation, cancellation, local question persistence/storage failures, speech interruption, English/French preferences, backend outages and browser page-cache restoration. Tests do not pretend AI endpoints exist. No live session mutation, approval, revocation or pairing request was sent to the running server; backend regression tests run in their own test process.

Initial sandbox network/process-inspection failures were rerun with approved read-only access where necessary. One diagnostic shell snippet had a quoting error and was corrected. The first stale-URL health check was blocked by the sandbox; the approved retry confirmed a timeout. These were diagnostic invocation issues, not frontend test failures. Existing non-failing Node module-type and Metro color-environment warnings remain; no risky module-format conversion was made to hide them.

## VS Code steps

1. Save intended edits in the existing window. Use **File → Open Workspace from File…** and select `walklin.code-workspace` in this checkout. Do not close a terminal that owns the healthy backend or active Metro while changing editor windows.
2. Open the real `mobile/src/components/LocalTools.tsx`; language mode must be **TypeScript React**. Run **TypeScript: Go to Project Configuration**; it should select `mobile/tsconfig.json`.
3. Run **TypeScript: Select TypeScript Version → Use Workspace Version**, then **TypeScript: Restart TS Server**. Select 6.0.3; no global TypeScript install is required.
4. Run **ESLint: Restart ESLint Server** if the extension is installed/enabled. Inspect **Output → ESLint** for the mobile/web project configuration, without disabling validation.
5. If stale entries persist, run **Developer: Reload Window** while preserving the server terminals, reopen LocalTools, and compare the Problems panel's source/code/path against actual CLI output. Check that unsaved tabs or another checkout are not being diagnosed. Use workspace trust/library approval only for this trusted checkout if VS Code requires it.
6. Any remaining entry requires its exact message, diagnostic source/code and file path. The screenshot count alone cannot prove a source defect. Do not change correct import paths or add suppression comments to clear an unexplained editor count.

## Samsung/dashboard steps

1. Leave the healthy backend on 8000 running. In Samsung's browser open `http://<current-laptop-WiFi-IPv4>:8000/api/v1/health`; expect `walklin-backend` and `ok`. Use the laptop's current active Wi-Fi address; loopback on the phone is not the laptop.
2. In the **existing Metro terminal for 8082**, reload the app to pick up the corrected `.env.local`. If the URL remains stale, stop only that Metro instance deliberately, then restart from `mobile` with `npx.cmd expo start --dev-client --port 8082 --clear`. This is a manual fallback, not a request to launch a duplicate Metro. Open the updated development client/printed link again.
3. The reload may discard in-memory credentials. Use the backend terminal's latest valid six-digit code to pair the phone. Pair the browser with the next fresh code. If an expired server code requires a backend restart, perform that only when ready to lose existing in-memory authorizations.
4. Use the existing web development server. If none is running, start `npm.cmd run dev` from `web`, then open its printed URL. Generate the eight-digit dashboard link code, preview and explicitly approve it on Samsung.
5. Start Assistant, verify moving video in Chrome, switch rear/front/rear, Stop, and Start again. Switch tabs/language without replacing an active session. Test denied permissions and recovery, local drafts, recording/playback and speech/Stop/replay.
6. Test temporary Wi-Fi loss and recovery, background/foreground cleanup and explicit Stop retry. Revoke browser access from the phone and confirm video stops. Refresh should not bypass pairing or phone approval.
7. Check French Copy success/failure text and the VS Code Problems panel separately; neither compiler success nor an APK opening proves all manual behaviors passed. This agent did not perform native-device verification.

## Changed files and Git safety

New or changed **in this stabilization pass**:

- Added `walklin.code-workspace`.
- Added `docs/final-stabilization.md`.
- Modified `web/src/components/DeviceLinking.tsx` (French text only).
- Updated ignored `mobile/.env.local` (local backend host only; not a commit candidate).

Existing Phase 4 work preserved: `mobile/package.json`, `mobile/package-lock.json`, `mobile/eslint.config.js`, `mobile/src/components/LinkedDashboards.tsx`, `mobile/src/components/OperationFeedback.tsx`, `mobile/src/hooks/{useAssistantSession,useBackendHealth,useLocalAudio,usePreferences}.ts`, `mobile/src/services/{speechService,walklinApi,webrtcService}.ts`, `web/src/pages/LiveSessionPage.tsx`, `tests/{client-integration,frontend-v2,mobile-phase2}.test.mjs`, `docs/ai-integration-contract.md`, and `docs/phase4-readiness.md`.

Protected files remain byte-identical to this pass's start:

- User-modified `tests/backend_compatibility.py`: SHA256 `8205191B4160E8C977C1DA4505C6B3710F036F99DCE9A932C255CDBCE4336AFD`.
- Existing untracked `test-results.txt`: SHA256 `368E547022055F08CEA9B97221EE344AA8C2CA281FBACAC166D09911EA2DAEEA`.

No branch change, reset, pull, commit, push, merge, PR, untracked-file deletion, backend source change or AI Engine change was performed. Generated export artifacts remain ignored under `.expo`.

## Readiness and remaining limits

The frontend passes automated checks and is ready for Phase 4 preparation review/commit. Do not accidentally stage the unrelated backend compatibility diff or `test-results.txt`; the local environment file remains ignored. The exact 36 editor entries remain unverified until their messages or refreshed editor state are available. Finish the short Samsung/dashboard/VS Code checks above before declaring manual acceptance complete.

Remaining pre-existing limits include current LAN-dependent addresses, no cross-network TURN setup, in-memory backend credentials/session state, prior documented npm advisories and unavailable AI contracts. This pass does not introduce another native dependency or require a new APK build. Nothing has been committed.
