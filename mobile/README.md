# Walklin mobile assistant

## Start in development

Install the locked packages with Node 24 and run an Expo development client with the native wake-word module. Use the same Wi-Fi network for the phone, Metro and the Application Backend during LAN development.

```powershell
Set-Location mobile
npm.cmd ci
$env:EXPO_PUBLIC_API_BASE_URL = 'http://<backend-lan-address>:8000/api/v1'
npx.cmd expo start --dev-client --lan
```

Use the loopback address only if the backend is reachable at loopback from the app runtime. For a physical phone on Wi-Fi, use the development backend machine’s LAN address and make the API port reachable on the private network. An installed standalone app uses the HTTPS address embedded at bundle time. Set `EXPO_PUBLIC_API_BASE_URL` to the staging or production Application Backend ending in `/api/v1` before building. This variable is public bundle metadata. Keep tokens, cloud keys and pairing codes out of it.

## Use the assistant

Pair with the backend’s six-digit code. To authorize a web dashboard, open Linked dashboards on the phone, preview its separate eight-digit approval code and approve the named browser. Revoke access from the same screen.

The camera stays off in standby. Grant camera and microphone access, then enable Hey Walklin in Settings. With the home screen open and focused, say “Hey Walklin,” wait for the listening cue and then ask your question. After the answer, wait for the wake-word indicator and repeat the phrase for another question. Speech immediately following the wake phrase can be clipped when Android transfers the microphone to the recorder. Foreground use is the supported interaction.

Start Assistant also opens the camera. Tap Ask Walklin to record and tap Stop recording to transcribe and ask. The manual recorder ignores speech silence and has a two-minute limit. Typed questions use the same answer flow. Cancel discards the active turn. Retry is available for a failed question after transcription. Replay reads the latest answer with voice feedback enabled. “Repeat that,” “Stop the camera” and “Goodbye Walklin” are local commands. Settings provides English and French, speech speed, voice feedback and wake controls.

Gemini is optional and off by default. The switch authorizes sending one current frame and the next question to the configured cloud provider through the Application Backend. Turn it off before submission to withdraw that authorization. A submission consumes the selection and the retry action uses local processing. Cancel discards the response locally. A request already delivered to the backend may finish there.

## Android packaging

Use a disposable short-path checkout on Windows and generate the Android shell from Expo configuration. Provision Sherpa from the pinned archives in an existing cache. Check the provisioning output before compiling. The release Gradle gate requires the Java classes, encoder, decoder, joiner, tokens, keywords and native libraries.

```powershell
npm.cmd ci
py -3.12 modules/walklin-wake-word/provision.py --cache <existing-archive-cache>
$env:EXPO_PUBLIC_API_BASE_URL = '<Maher-provided HTTPS API base ending in /api/v1>'
npx.cmd expo prebuild --platform android --no-install
Set-Location android
.\gradlew.bat :app:assembleRelease "-PreactNativeArchitectures=arm64-v8a"
```

A generated Android release using the debug keystore is an internal test build. Check the certificate with Android SDK `apksigner verify --print-certs` and check the APK ZIP for the JS bundle, wake model assets and ARM64 Sherpa and ONNX Runtime libraries. Build with the deployment signing key for production distribution.

For startup problems, check the embedded API address, backend health, both Android permissions and the first sampled camera frame. Camera capture can stop when the app leaves the foreground. Wake listening stops when the home screen or Android window loses focus. Locked-screen and system-wide activation require a separate Android design.

[Backend integration handoff](BACKEND-HANDOFF.md)
