# Walklin V3 — Phase 6 frontend reliability, accessibility, and readiness

Date: 14 November 2026. Branch: `mario/frontend-v2`.

## Implemented changes

Phase 6 fixes the localized question-save speech path and adds regression coverage for its timing and replay behavior. No backend, AI Engine, API contract, database schema, WebRTC payload, or dependency was changed.

The mobile and web reliability paths were audited against the current frontend implementations and existing regression tests. Existing guards already cover serial backend health probes, explicit retry, pairing duplicate prevention, retained session ownership after failed termination, camera/WebRTC cleanup, background cancellation, dashboard authorization polling, viewer recovery, reconnect retry, and stale response fencing. Those paths were left unchanged to avoid destabilizing the Phase 1–5 integrations.

## French TTS investigation and fix

The English and French `saved` strings are both correctly localized in `copy.ts`, and `speechService` stores the actual message and selected speech language together for replay. However, `useQuestions` previously read its selected language from a ref updated in a passive effect, and it did so only after the asynchronous local-storage write completed. If the language changed between Save and storage completion, that ref could identify the newer locale rather than the locale in effect when the user saved. This could pair the wrong confirmation phrase and voice, or produce a stale-language confirmation.

`useQuestions.save` now snapshots the selected language, translated confirmation string, and voice-feedback setting when the user activates Save. After successful persistence, it speaks that snapshot using the matching `english`/`french` voice selector. Failed storage writes still do not announce a successful save. Replay deliberately repeats the last actual utterance in its original language, even if the interface language has since changed; changing the interface never silently translates or relabels a message already spoken.

Automated regression coverage checks English and French confirmation text, actual selected `en-US`/`fr-FR` voices, both language-switch directions, rapid switching, a language switch while the storage write is pending, replay after switching the UI language, disabled voice feedback, and storage failure without a false success announcement. Existing speech-service tests also cover stop interruption, replay, and prevention of late native completion from reviving a stopped utterance.

**Samsung verification:** The user reports manually confirming on a Samsung Android phone that the French Save Question confirmation is spoken in French. This is user-reported physical-device verification; this automated run did not independently test audio output or replay behavior on the handset. Automated tests verify the text and locale passed to Expo Speech, not the handset's audible pronunciation.

## Mobile reliability audit

Existing mobile code and tests cover:

- Reachability independently from pairing/authentication, with serial health checks, bounded polling, manual retry, and background/unmount aborts.
- Pairing input validation, duplicate-submit locks, safe error feedback, and expired-auth handling.
- Session creation locks, camera permission denial, WebRTC publisher events, session-end retry, authentication loss, and retention of session ownership when cleanup fails. New regression tests cover an expired pairing code, duplicate pairing taps, successful pairing retry, and retry after session creation failure without a false active session.
- Camera track interruption cleanup, generation/peer ownership fences, foreground/background lifecycle cleanup, and local recording cleanup.
- Local questions remain persisted drafts; no draft submission, transcript, or AI response is inferred.

No new status or server behavior was invented. No additional change to these already-covered flows was indicated by this audit.

## Accessibility audit

The existing mobile shared controls expose button roles, labels, disabled/busy states, and 54px minimum button height. Screens use safe areas and scrolling layouts; text scales by default; permission, audio, and connection status use accessible notices/live regions. Camera preview has an accessibility label; language and speech-speed options expose radio roles and checked state. Phase 5 recording controls add localized status, an accessible duration label, reduced-motion-aware animation, and screen-reader-hidden decoration.

The web dashboard uses native buttons, labeled form controls, video labels, and `role=status`/`role=alert` for live and error status. Existing responsive CSS and semantic controls were retained. No separate accessibility redesign was warranted by this audit; TalkBack, keyboard-only, and large-font checks remain manual.

## Web reliability audit

The dashboard health service distinguishes checking/online/offline and ignores late updates after disposal. Live session polling is serial and abortable; failed discovery clears stale availability, preserves safe error feedback, and retries with backoff. Viewer teardown is tied to session replacement, authorization revocation, page unload, and unmount. Failed/closed viewers expose an explicit retry; playback blocking exposes a user-initiated play control. Existing tests cover authorization loss, session termination/replacement, publisher waiting, viewer failure/retry, and browser page-cache restoration.

No API or user-visible status change was needed; no web file was modified.

## Audio lifecycle and future AI readiness

No recording, transcript, submitted question, answer, or AI job is conflated. Expo recording remains local; existing lifecycle logic handles microphone permission, limits, cancellation, session stop, and backgrounding. Expo Speech remains the playback adapter; replay uses the stored utterance and locale, and speech generation fencing prevents overlapping playback.

The future AI integration contract remains [ai-integration-contract.md](./ai-integration-contract.md). Maher must provide approved Application Backend endpoints and request/result/error contracts, auth/ownership rules, timeouts and retry/idempotency behavior, cancellation semantics, audio format and duration limits for STT, result language, and media consent/retention. No frontend AI integration can be enabled before those contracts and real services exist.

## Tests and checks

Final command results from this Phase 6 change:

| Scope | Command | Result |
| --- | --- | --- |
| All frontend Node tests | `node --test tests/*.test.mjs` | 88 passed, 0 failed |
| Focused mobile speech/reliability tests | `node --test tests/mobile-phase2.test.mjs tests/client-integration.test.mjs` | 54 passed, 0 failed |
| Mobile lint | `npx.cmd expo lint --no-cache` from `mobile` | Passed, 0 errors/warnings |
| Mobile TypeScript | `npx.cmd tsc --noEmit` from `mobile` | Passed |
| Expo SDK alignment | `npx.cmd expo install --check` from `mobile` | Passed; dependencies up to date |
| Android JS export | `npx.cmd expo export --platform android --output-dir <temporary directory>` from `mobile` | Passed; Metro/Hermes bundled 1,222 modules; temporary output removed; not a native APK build |
| Web build | `npm.cmd run build` from `web` | Passed |
| Web lint | `npm.cmd run lint` from `web` | Passed |
| Backend-owned tests | `$env:PYTHONPATH='backend'; .\backend\.venv312\Scripts\python.exe -m pytest backend/tests -q -p no:cacheprovider` | 34 passed |
| Backend plus compatibility suite | `$env:PYTHONPATH='backend'; .\backend\.venv312\Scripts\python.exe -m pytest backend/tests tests/backend_compatibility.py -q -p no:cacheprovider` | 38 passed, 2 failed |
| Diff whitespace | `git diff --check` | Passed |

### Compatibility failures investigated

The two failures are in the protected, pre-existing `tests/backend_compatibility.py`. Both test cases pair a dashboard, but do not preview and approve a dashboard link before asserting that it can read a session or negotiate a viewer. The current documented contract in `ai-integration-contract.md` grants those operations only to an actively linked dashboard and specifies a non-enumerating HTTP 404 for unrelated dashboards. `backend/app/api/sessions.py` and `backend/app/api/webrtc.py` enforce that rule. The observed 404s therefore match the current authorization contract; the compatibility test's HTTP 200 expectations appear outdated/incomplete rather than indicating a frontend regression.

The backend and protected test were not changed. **Requires Maher:** confirm that active dashboard linking is the intended contract and reconcile the compatibility test setup/expectations (or update the contract/backend if the intended policy differs). Until that ownership decision is made, the combined suite remains 38 passed and 2 failed; backend-owned tests independently pass 34/34.

The Node runner emitted its existing `MODULE_TYPELESS_PACKAGE_JSON` warning for `mobile/src/services/apiConfig.ts`; all tests passed. `git diff --check` passed with only Git's existing LF-to-CRLF working-copy warnings.

This automated run did not perform a physical-device session or a browser visual/accessibility session. The user-confirmed Samsung French TTS check above is the only physical-device result reported here.

## Manual testing checklist

### Samsung Android

1. French Save Question speech has been manually verified by the user on Samsung. When a device is next available, verify replay, English speech, and replay after language switches.
2. With voice feedback disabled, verify the question persists with no spoken confirmation.
3. With TalkBack and large font enabled, verify Save, recording controls, permission/status messages, language choices, and replay controls are reachable and understandable.
4. Test microphone/camera denial and recovery, rapid Start/Stop, Wi-Fi loss/recovery, session end, backgrounding, and return to foreground. Verify there is no duplicate session or microphone indicator left active.
5. Verify recording stop/cancel/restart/playback, the duration limit, speech stop/replay, and no overlap between recording, clip playback, and TTS.

### Web dashboard

1. Exercise backend offline → online recovery and verify the UI does not claim connected before a successful health/discovery check.
2. Test pairing failure/expired code, retry, and successful phone authorization with a fresh code.
3. Start/stop phone publishing, interrupt network/video, restore connectivity, and use the explicit viewer retry where needed.
4. Revoke authorization and verify the viewer closes; test keyboard-only controls, visible focus, responsive sizes, and screen-reader status announcements.

## Remaining limitations

- Physical TTS voice/pronunciation, TalkBack behavior, native audio interruption, and Samsung camera/microphone behavior require device verification.
- The user has confirmed French Save Question speech on Samsung; replay and the additional physical-device cases above were not independently verified in this run.
- WebRTC still depends on the existing backend and network/ICE environment; frontend retry cannot repair unavailable backend services.
- AI OCR, object detection, STT, question answering, and server-side conversation history remain unimplemented pending Maher's approved contracts and services.
