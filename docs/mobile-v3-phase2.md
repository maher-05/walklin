# Walklin mobile redesign — Phase 2

Implemented on `mario/frontend-v2`. Phase 3 and wake-word activation have not started. No backend or web implementation, API contract, multimedia database, or existing uncommitted backend compatibility test was changed. No commit, push, merge, or branch switch was performed.

## Delivered

- Dark navy and mint visual identity, shared spacing/type/radius/touch tokens, reusable cards, buttons, headings, notices and badges.
- Assistant dashboard with a native animated orb, real connection state, session timer, explicit Start/Stop and retry controls, camera/microphone permission states, backend health/retry, and quick access to dashboard links and local tools. The orb respects Reduce Motion and releases its animations on cleanup.
- Professional 4:3 preview of the existing WebRTC stream. No second camera capture or fictitious video is introduced. Camera-required states provide permission or Android Settings recovery.
- Separate Connected Dashboards tab. The existing mobile bearer-token preview, deliberate approval, listing and confirmed revocation flows remain intact. Blur invalidates stale requests and clears approval codes/previews; returning refreshes current authorizations, including when a previous request was still pending.
- Settings with persisted English/French selection, voice feedback, speech speed/test, permissions and privacy. Voice testing is disabled while recording. Questions remain local and explicitly have no AI answer integration; wake-word availability is not claimed.
- Expo Router with persistent root session ownership. Switching tabs does not replace authentication or stop/recreate the publisher. Stop remains available on secondary screens. The paired badge opens Settings rather than pairing another phone over an active session.
- Safe-area top/side protection and bottom-inset-aware tabs; scrolling, keyboard-aware forms, wrapped layouts, tablet width limits, scalable text, accessible roles/states, minimum 48-point controls, and text alongside status colors.
- The large DashboardScreen is split into session, audio, preferences, questions and backend-health hooks. Session operation locks, generation fences, peer cleanup, connection deadlines, failed-Stop retries, authentication recovery and background/unmount media cleanup are retained. Permission status refreshes after returning from Android Settings. Health probes run serially and pause in the background. Tokens stay in memory.

## Files

Updated:

- `mobile/App.tsx`, `mobile/index.ts`, `mobile/app.json`, `mobile/package.json`, `mobile/package-lock.json`: Router entry/config, Android keyboard and dark system UI, SDK-aligned dependencies.
- `mobile/src/navigation/AppNavigator.tsx`: three localized Router tabs and safe bottom spacing.
- `mobile/src/screens/DashboardScreen.tsx`, `SettingsScreen.tsx`: redesigned screens using shared state and controls.
- `mobile/src/components/LinkedDashboards.tsx`: inline secure linking UI, styling and focus/request cleanup.
- `mobile/src/constants/colors.ts`: shared palette.
- `tests/client-integration.test.mjs`, `tests/frontend-v2.test.mjs`: adapt existing lifecycle/security tests to the actual extracted hooks, inline linking screen and Router. Existing API, publisher, viewer and authorization assertions remain.

Added under `mobile/src/`:

- `app/_layout.tsx`, `app/index.tsx`, `app/dashboards.tsx`, `app/settings.tsx`.
- `state/AssistantProvider.tsx`.
- `hooks/useAssistantSession.ts`, `useLocalAudio.ts`, `usePreferences.ts`, `useQuestions.ts`, `useBackendHealth.ts`.
- `components/ui.tsx`, `AssistantOrb.tsx`, `CameraPreview.tsx`, `LocalTools.tsx`, `NavigationIcon.tsx`, `PairingSheet.tsx`, `SessionControl.tsx`.
- `screens/ConnectedDashboardsScreen.tsx`.
- `constants/theme.ts`, `constants/copy.ts`, `services/errorFeedback.ts`.

Also added `tests/mobile-phase2.test.mjs` and this report. Removed unused `ActionCard.tsx`, `StatusCard.tsx` and `constants/translations.ts`, replaced by the shared components and complete mobile copy dictionary.

Router requires SDK-compatible native dependencies: Expo Router, screens, safe-area context, linking and constants. Expo system UI applies the Android dark appearance. React DOM is pinned to the same 19.3.0 patch as React to satisfy Router's peer dependency without upgrading React. No animation, icon, UI-kit, or wake-word library was added. A new native development build is required.

## Validation

| Check | Result |
| --- | --- |
| `node --test tests/client-integration.test.mjs tests/frontend-v2.test.mjs tests/mobile-phase2.test.mjs` | 53 passed; 0 failed, skipped or cancelled |
| `node mobile/node_modules/typescript/bin/tsc --noEmit --incremental false -p mobile` | Passed |
| `node web/node_modules/eslint/bin/eslint.js --config scripts/mobile-eslint.config.mjs mobile --no-cache` | Passed existing focused mobile lint |
| `python -B tests/backend_compatibility.py` using `backend/.venv312` | 6 passed, 0 failed |
| `python -B -m pytest -p no:cacheprovider` in backend using `.venv312` | 34 passed, 0 failed |
| `npx.cmd expo install --check` with `EXPO_OFFLINE=1` in mobile | Dependencies up to date against the installed SDK's bundled compatibility table |
| `npx.cmd expo export --platform android --output-dir dist-phase2` | Passed Android Metro/Hermes production export; generated output removed after verification |
| `git diff --check` | Passed |

The first dependency check flagged the online installer's newer safe-area version; it was aligned to the installed SDK's `~5.10.1` requirement and rechecked. React DOM peer resolution and Windows trusted-CA setup were resolved without forcing dependency resolution or disabling TLS. Installation reports eight moderate npm advisories; no automatic audit fix or unrelated upgrades were applied.

The JavaScript tests use injected native/browser doubles and lightweight hook/component harnesses. New checks cover storage hydration/write ordering, late completion, health polling/background cleanup, question save/delete, translation parity, accessibility props, width constraints, localized Start/Stop, safe paired navigation and provider ownership. Width assertions are not Yoga layout or screenshot tests. Backend compatibility includes real synthetic video negotiation/frame checks, but does not run the redesigned Android app.

No Samsung/emulator rendering, physical camera, TalkBack, gesture/three-button system navigation, APK compilation, EAS cloud build or cross-network streaming was verified here. The Android export validates JavaScript bundling, not an installable APK. ADB was unavailable. Native/device acceptance below is still required. Existing WebRTC uses the existing LAN connectivity configuration; this phase adds no TURN service or backend AI capabilities.

## Run on the Samsung phone

Use separate PowerShell terminals. Keep the phone and laptop on the same Wi-Fi, with client isolation disabled. Retain existing configuration and credentials.

1. From the repository root, run the backend without reload, which would clear in-memory pairing/session data:

   ```powershell
   & .\backend\.venv312\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port 8000
   ```

2. Check `ipconfig` for the laptop's current Wi-Fi IPv4 address. In the existing `mobile/.env.local`, set `EXPO_PUBLIC_API_BASE_URL=http://<laptop-WiFi-IPv4>:8000/api/v1`. Preserve other entries. From Samsung's browser confirm `http://<laptop-WiFi-IPv4>:8000/api/v1/health` responds. Allow the backend and Metro through Windows Firewall on the private LAN if needed.

3. Build a new native development client. The old APK does not contain the new Router/native dependencies. From `mobile`:

   ```powershell
   npx.cmd eas-cli@latest build --profile development --platform android
   ```

   Sign in to the project's authorized Expo account if prompted. Open the resulting EAS installation link on Samsung and install the APK, allowing installation from that browser when Android asks. Expo Go cannot run this app's WebRTC native module. Dependencies are already installed in this working tree; a fresh checkout uses `npm.cmd ci` in `mobile` first. This report does not claim that a cloud build has already run.

4. Still in `mobile`, start Metro:

   ```powershell
   npx.cmd expo start --dev-client --port 8081 --clear
   ```

   Open Walklin's new development client and scan the terminal QR or open the printed development link. Restart Metro after changing the public backend URL. A full JS reload intentionally loses in-memory pairing; changing tabs does not.

5. From a separate terminal in `web`, run `npm.cmd run dev -- --host 0.0.0.0` and open the printed URL on the laptop. Keep its existing backend proxy configuration. Obtain fresh pairing codes through the existing backend/dashboard pairing flow. Phone pairing uses a six-digit mobile code; dashboard authorization uses the separate eight-digit approval code.

## Device acceptance checklist

1. At default and large Android font/display sizes, inspect all three tabs, keyboard forms and empty/error states in English and French. Repeat with gesture navigation and three-button navigation. Confirm the status bar, camera cutout, bottom controls and keyboard obscure no content. Enable TalkBack and Remove animations; controls should remain understandable and the orb should stop pulsing.
2. Pair the mobile client. Start Assistant, granting camera permission. Confirm the camera preview moves, status becomes connected after the real peer connects, and the timer advances. Double-tapping Start must not create multiple sessions. Microphone recording is a separate local tool and is not required for video-only publishing.
3. While active, switch to Settings and Connected Dashboards and back. Confirm the same session ID and uninterrupted stream; change UI language and voice settings without replacing the session. Use Stop from a secondary tab and confirm the camera indicator goes off and session ends.
4. Pair the browser dashboard and generate an approval code. On the phone's Connected Dashboards tab preview it, inspect the browser label/privacy warning and expiry, then deliberately approve. Confirm browser automatic discovery and moving phone frames. Cancel another preview without approving; try an expired code.
5. Revoke the authorized dashboard with confirmation. Confirm the browser loses access; refresh must not restore access. An unlinked dashboard must receive the backend's non-enumerating 404 when reading or negotiating another phone's session.
6. Deny camera/microphone once and permanently; verify explanations and Settings recovery. Return from Android Settings and confirm permission badges refresh. Turn Wi-Fi off/on and verify honest health/error states, retry, and failed-Stop handling. Restart the backend to expire pairing and confirm recovery asks for a fresh mobile pair.
7. Start a session, background the application, and return: local camera/audio should stop and the app should attempt server termination, retaining retry if termination fails. Repeat navigating away during a pending linking preview/list request; late results must not approve anything or overwrite a newer preview.
8. Record/play local audio, save/delete a local question, restart the app and confirm language/voice/question persistence. Verify unavailable AI answers and wake-word activation are explicitly described as unavailable.

Stop after this Phase 2 acceptance run. Phase 3 requires separate approval.
