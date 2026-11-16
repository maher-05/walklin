# Walklin V3 — Phase 5 voice assistant frontend

Date: 14 November 2026. Branch: `mario/frontend-v2`.

## Summary

Phase 5 extends the existing Android-local microphone recorder and Expo text-to-speech controls. It does **not** implement speech recognition, question submission, AI answers, or a backend audio API. The only “processing” state here means finalizing a local recording; it explicitly says no transcription is running.

No development/mock adapter was added: there is no useful mock result that can be shown without risking confusion with real transcription or AI. Existing local questions remain editable/deletable drafts, and existing session, camera, dashboard, and backend contracts are unchanged.

## Existing features reused

- `useLocalAudio` and Expo Audio already request microphone permission, record on the phone, cap clips at 120 seconds, play the current clip, and avoid starting a second recorder operation.
- `speechService` already uses Expo Speech, selects an available English/French voice, applies the saved speed, chunks long text, supports replay/stop, and fences stale native callbacks.
- `useAssistantSession` is the root-owned camera/session lifecycle. It already stops media on backgrounding, authentication loss, session end, and provider cleanup.
- `useQuestions` stores local drafts with timestamps and preserves edit, delete, clear-confirmation, and storage-error behavior.
- `copy.ts`, the shared `Button`/`Notice` styles, and the navy/turquoise/blue palette provide localization, contrast, and accessible control patterns.

The microphone records a local audio clip; it does not produce text. Saved questions are not submitted. TTS speaks real caller-supplied Walklin messages, not AI answers.

## Architecture and states

`useLocalAudio` owns microphone permission, recording, local clip playback, and recording status. It receives the current speech-service status so the UI can report actual TTS playback without adding a second speech implementation. `useAssistantSession` calls its stable `cancelRecording` action during session termination, backgrounding, authentication cleanup, and owner cleanup. Closing or leaving Local Tools also cancels a recording and stops playback.

The state sequence is:

```text
idle → requestingPermission → listening → processing → completed
                 │                │           │
                 └────────────────┴───────────┴→ cancelled
                 └──────────────────────────────→ error
```

- `processing` is only local file finalization. The UI states that speech recognition is not running.
- `completed` means a local recording URI is available; it does not mean a transcript, question, or AI answer exists.
- `speaking` reflects the existing Expo Speech service while an actual message is being spoken. Its stopped/completed state returns to the current recording state.
- `error` covers permission, recorder, player, and audio-mode failures; localized notices identify the recoverable action.
- `cancelled` confirms a local capture was stopped without saving/sending it.

No assistant-response or pending-AI conversation messages are fabricated. The existing question history and timestamps remain the only persisted question UI.

## Recording lifecycle

1. Read the OS microphone grant on mount and refresh it when Walklin returns to the foreground.
2. On Start, acquire the operation lock, request permission if needed, stop current speech/playback, set recording audio mode, prepare the Expo recorder, then start capture.
3. Show listening status, a reduced-motion-aware animated indicator, and elapsed time. Auto-stop at the existing two-minute limit.
4. On Stop, enter local finalization, stop the recorder, expose the returned local URI for playback, and restore non-recording audio mode.
5. On Cancel, invalidate the in-flight attempt, stop capture when possible, clear the clip reference, restore audio mode, and report cancellation. A late permission/prepare completion cannot restart the microphone.
6. Recording errors restore the audio mode and release the duplicate-operation lock. If cleanup itself fails, the UI surfaces an audio-mode error.
7. Cancel is wired to Local Tools close/unmount, assistant-session Stop, app backgrounding, auth invalidation, and root-owner cleanup.

Clip URIs are temporary local Expo resources; they are not uploaded or added to the persisted question history. Device-native permission prompts, output, interruption behavior, and cleanup still require Samsung testing.

## Speech playback

Local Tools now shows the actual speech-service status and offers replay/stop controls. Replay uses `replayLastSpeech`, preserving the original text and its English/French language; language selection for new speech continues to use the current preference. Speech errors and unavailable installed voices remain explicit. Existing generation fencing prevents overlapping playback and stale callbacks from advancing old speech. Closing Local Tools stops speech and local clip playback.

No assistant-response audio exists until real answer text is supplied by the approved backend integration.

## Future integration points awaiting Maher

The frontend boundaries are intentionally separate:

1. **Audio recording:** Expo recorder yields a local URI; current behavior is device-only.
2. **Speech recognition:** not implemented. Needs an approved Application Backend upload contract, accepted codec/size/duration, language rules, consent/retention, timeouts, and error shapes.
3. **Question submission:** not implemented. A transcript or typed draft must require a distinct explicit submit action and an approved request/session/frame contract.
4. **Assistant response handling:** not implemented. Needs real response/job identity, authorization, status/terminal/error semantics, timeout/retry/cancel behavior, and stale-session fencing.
5. **Text-to-speech:** already works locally for real supplied text through `speechService`; future answer text can use this service after request/session validation and with its actual language.

The public API remains the one listed in [the AI integration contract discussion](./ai-integration-contract.md). No AI endpoint, mock transcription, mock answer, production switch, or new API contract was added.

## Localization and accessibility

All new status, permission, error, cancel, replay, stop, and disclosure copy has English and French entries. The translation-key parity test covers both dictionaries. The microphone action and clip duration are labeled, live status is announced politely, errors use the shared alert notice, and the pulse is hidden from the accessibility tree and disabled when reduced motion is enabled. Existing saved question text remains selectable and date/time is localized.

## Verification

| Scope | Command | Result |
| --- | --- | --- |
| Frontend regression | `node --test tests/*.test.mjs` | 84 passed, 0 failed |
| Mobile lint | `npx.cmd expo lint --no-cache` from `mobile` | Passed, 0 errors/warnings |
| Mobile types | `npx.cmd tsc --noEmit` from `mobile` | Passed |
| Expo dependencies | `npx.cmd expo install --check` from `mobile` | Passed; dependencies up to date |
| Android bundle compatibility | `npx.cmd expo export --platform android --output-dir <temporary directory>` from `mobile` | Passed; Metro/Hermes bundled 1,222 modules |
| Web production build | `npm.cmd run build` from `web` | Passed |
| Web lint | `npm.cmd run lint` from `web` | Passed |
| Backend regression | `$env:PYTHONPATH='backend'; .\backend\.venv312\Scripts\python.exe -m pytest backend/tests tests/backend_compatibility.py -q -p no:cacheprovider` | 40 passed |
| Diff whitespace | `git diff --check` | Passed |

The Node runner emitted its existing `MODULE_TYPELESS_PACKAGE_JSON` warning for `mobile/src/services/apiConfig.ts`; it did not fail a test. Native device/APK execution is not represented by these automated checks.

## Android build requirement

Phase 5 changes only JavaScript/TypeScript, tests, and documentation; it adds no native dependency, config plugin, permission, or app configuration change. **No new development APK is required specifically for Phase 5.** Use the Phase 4 SDK 58 development APK for manual testing. If that APK has not yet been rebuilt with the Phase 4 native dependency updates, build/install it before testing. The Android Metro export above verifies the JS bundle, not a native APK.

## Manual Samsung Android checklist

1. Run the existing Phase 4 SDK 58 development build; verify normal and large font scales, compact portrait layout, TalkBack, and reduced-motion behavior in English and French.
2. Open Local Tools and start a recording. Confirm the OS prompt, listening announcement, animated status, elapsed time, and Android microphone indicator.
3. Deny microphone access; confirm the localized explanation and Android Settings action. Grant access and retry.
4. Stop a short clip; verify local-finalization status, completed/local-only disclosure, and playback. Pause and stop/rewind, then record again.
5. Cancel during capture and close Local Tools during capture. Confirm the microphone indicator turns off and no clip is shown as completed.
6. Let a recording reach the two-minute cap. Verify automatic stop, usable local playback if Android supplies a URI, and no upload.
7. Start a camera session, record locally, then stop the assistant. Confirm both the recorder and camera session terminate; repeat while backgrounding Walklin.
8. Use replay and stop for existing English and French spoken messages. Confirm speech does not overlap clip playback or recording; test unavailable language voices.
9. Edit/delete/clear saved questions and verify timestamps/local persistence. Confirm drafts are never submitted and no AI response/history appears.
10. Recheck pairing, dashboard authorization, live camera, camera switching, and Stop/retry so existing session behavior remains intact.

## Limitations

- No real speech-to-text, visual question answering, assistant response, AI job status, or response conversation history is available.
- Local finalization is not AI processing; no transcript is inferred from the audio.
- A recording is a temporary device-local clip, not durable storage.
- No APK or physical Samsung device was built/tested as part of these frontend-only changes.
