# Phase 8.1 foreground wake word on Samsung

Phase 8.1 is a one-shot foreground test. Say **Hey Walklin** to start the
existing Expo Audio question recorder, then finish the recording manually.
The wake panel is development-only. The accessible **Ask a question** /
**Poser une question** button uses the same recorder path and works with an
APK that lacks the native module. This milestone does not submit a question
automatically. Existing recording, Camera AI and dashboard tools remain available.

## Build inputs

The breakout Android Expo module lives in `mobile/modules/walklin-wake-word`.
It uses Sherpa-ONNX 1.12.34's official Android AAR and the upstream English
GigaSpeech Zipformer KWS model dated 2024-01-01. The provisioner verifies
both pinned SHA-256 digests and validates the Hey Walklin tokens against
the selected vocabulary. The Android library classes and native binaries
come from one AAR and support arm64-v8a, armeabi-v7a, x86_64 and x86.
The engine runs on CPU with one inference thread. The app does not need
a wake vendor account, API key or network access for keyword detection.

The engine repository uses Apache-2.0. The pinned model's archived README
declares Apache License 2.0 and is carried into the packaged model assets.
The AAR and models are not stored in Git. Keep the model attribution and
engine and third-party notices in any distributed package and confirm
their terms with the project before publishing model-containing APKs.
This procedure is for your local device proof of concept.
[Official Android library release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.12.34) · [Upstream model release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models) · [Model documentation](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html)

Use Windows PowerShell from the new Phase 8.1 checkout. Install Python
3.11 or later, Node/npm, and a JDK supported by the generated Android Gradle
toolchain. Install Android SDK Command-line Tools, Platform Tools, Android
SDK Platform 37.0 (package `platforms;android-37.0`), Build Tools 37.0.0 and NDK 27.1.12297006 with Android Studio's
SDK Manager. Accept the SDK licenses there. The Expo SDK 58 configuration
uses these package versions. Verify the SDK location in Android Studio.
[Android development tools](https://developer.android.com/studio) · [Expo local development builds](https://docs.expo.dev/develop/development-builds/overview/)

```powershell
# From the repository root on the Phase 8.1 branch
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$env:JAVA_HOME = Read-Host 'Full path to your JDK'
$adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
python .\mobile\modules\walklin-wake-word\provision.py
Set-Location mobile
npm.cmd ci
npx.cmd --no-install expo prebuild --platform android --no-install
Set-Location android
.\gradlew.bat :app:assembleDebug "-PreactNativeArchitectures=arm64-v8a"
```

The arm64 build is appropriate if `adb shell getprop ro.product.cpu.abi`
returns `arm64-v8a`. Otherwise use the reported, supported ABI when building.
Provisioning writes to ignored paths. Without the prepared assets, the debug
APK uses the unavailable-engine stub. Release builds also use the stub.
An Android JavaScript export alone cannot test this native module.

On Samsung, enable Developer Options and USB debugging, connect by USB, and
accept the phone's debugging prompt. From `mobile/android` run:

```powershell
& $adb devices
& $adb shell getprop ro.product.cpu.abi
& $adb install -r .\app\build\outputs\apk\debug\app-debug.apk
```

If Android reports a signing mismatch with an existing Walklin APK, preserve
any recordings you need and resolve how to keep or replace that APK before
uninstalling. Uninstalling clears local app data. The local build does not
consume EAS build resources. An EAS build needs a separate debug-build
configuration and a build-time provisioning step because the generated model
and engine files are ignored, so the existing cloud profile alone is not this
spike's build procedure.

## Start Walklin

1. In the Phase 8.1 checkout, follow the [installation guide](getting-started/installation.md)
   and prepare the backend and worker environments and model weights. Use
   `scripts/setup-local.ps1` and the existing ignored environment files
   workflow. Keep provider keys and worker tokens out of mobile configuration.
   The backend transcription route also needs `python-multipart` in its Python
   environment if a fresh installation reports it missing.
2. From the repository root, run `.\scripts\start-hybrid.ps1 -Mode Start`
   using the configured Docker environment. Run the [Phase 7.5 LAN procedure](phase75-samsung-test.md)
   instead if using the all-Windows fallback. Verify Application Backend
   `/api/v1/health`, the dashboard and Metro. If starting Metro separately,
   set `EXPO_PUBLIC_API_BASE_URL` to the current laptop LAN address with
   `/api/v1`, then run `npx.cmd --no-install expo start --dev-client --lan`
   from `mobile`. Use one Metro instance.
3. Connect Samsung to the same LAN. Open the new development APK and its
   Metro link, pair using the current unused code, and allow microphone
   permission **before** starting the camera session. Start the session,
   approve the dashboard, and leave authorized live video visible.

## Run the physical checks

1. Confirm **Wake engine available** in **Wake-word testing**. Tap **Start
   wake listener** in the active session. Wait for **Listening for Hey
   Walklin**. Say the phrase and watch for exactly one increment in
   **Wake detections**, **Wake microphone released**, and **Question
   recorder acquired the microphone**. Speak only after the ready
   feedback, then tap **Finish recording**. Check playback or use the
   existing manual transcription action.
2. Repeat ten quiet attempts per test speaker, arming explicitly for each.
   Test English and French interface settings and representative pronunciations
   of the same phrase. The initial target is at least 9/10 per speaker.
   Record counts, misses, clips that start late and wake-to-ready latency.
   Use the phrase-end and ready timestamps from an external stopwatch or
   observed recording. Avoid attaching audio or imagery to diagnostics.
3. Run a 15-minute negative test with ordinary conversations and TV noise
   without the phrase. Target zero false activations. Run separate positive
   tests with the same noise sources. Repeat the phrase quickly during a
   handoff and confirm one recorder start per arm.
4. Tap **Ask a question** with wake stopped and again while wake is armed.
   Both should start the same recorder. Confirm one capture, manual completion
   and normal manual tools. Repeat with a stub/unavailable engine if possible.
5. With wake armed, start local clip playback and trigger an existing spoken
   feedback action. Confirm the detector releases before sound playback and
   does not hear or reactivate during it. Rearm explicitly after playback
   finishes. Verify microphone permission denial and recovery.
6. Arm, then navigate away or background/lock the phone. Verify the detector
   releases and does not rearm on return. The existing app can end the camera
   session on backgrounding. Repeat with **End session**. Foreground Start and
   Stop wake, manual handoff and recording must leave the approved video
   connection playing. The deliberate End session action stops it.
7. Record build identifier, Android version, device model, ABI, quiet/noisy
   results, handoff timing, failures and any observed video interruption
   without including keys, pairing codes, raw audio or recorded content.

## Ownership and recovery

The native worker owns Android `AudioRecord` while armed. PCM is kept in
memory for the detector and is never logged, written to disk or uploaded.
A wake event is emitted after native mic release. The JS controller checks
the run ID and awaits native stop acknowledgement before invoking Expo
Audio. Session end, navigation blur, permission loss, backgrounding and
competing audio invalidate the run. Release failure blocks another audio
owner until Stop can confirm release. To recover from a persistent failure,
reopen the app and try manual activation. There is no background listener,
pre-roll, automatic silence detection, automatic upload or automatic TTS in
this milestone.
