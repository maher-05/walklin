# Walklin mobile assistant

## Start in development

Install the locked packages with Node 24 and run an Expo development client with the native wake-word module. Use the same Wi-Fi network for the phone, Metro and the Application Backend during LAN development.

```powershell
Set-Location mobile
npm.cmd ci
$env:EXPO_PUBLIC_API_BASE_URL = 'http://<backend-lan-address>:8000/api/v1'
npx.cmd expo start --dev-client --lan
```

The API URL is an optional initial value. A saved URL overrides it on restart. Use an explicit private LAN IPv4 address for HTTP or an HTTPS address with a trusted certificate. Keep credentials out of the URL.

## Connect the standalone APK

1. Start the existing backend using Maher's hybrid launcher and read the LAN IPv4 address it displays.
2. Connect the phone to the same trusted Wi-Fi as the backend laptop.
3. Install the standalone APK and open **Settings > Backend Connection**.
4. Enter the backend API URL, for example `http://<backend-lan-ip>:<backend-port>/api/v1` (use the port shown by the launcher).
5. Select **Test Connection** and then **Save Connection**. The test checks Walklin health independently of enrollment and AI workers.
6. Wait for the phone to connect automatically. Use Start Assistant when you want to begin a camera session.

After changing Wi-Fi, stop the camera session before entering and saving a new backend address. Saving the new address clears local authorization for the old backend and automatically enrolls the phone with the new backend when it is reachable. The same APK works on the new network.

## Use the assistant

Open **Connect a phone** on the dashboard and send a request to the desired phone. The phone shows the dashboard name and Accept and Reject buttons. With voice feedback enabled, it also announces the request. The dashboard can claim viewing access after the phone accepts. Revoke access from Connected Dashboards on the phone.

Voice decisions work in standby on supported backends. Choose **Respond by voice** on the named request, wait for the prompt, then choose **Record command**. Say the displayed approval or rejection phrase and choose **Finish recording**. The phone prompts for a separate matching confirmation recording. The dashboard can claim viewing access only after the backend accepts the confirmation. Accept and Reject remain available. The STT image must include the recognition-evidence update.

The camera stays off in standby. Start Assistant and wait for the authenticated camera session to become active before asking questions. Tap Ask Walklin to begin recording and tap Stop recording to submit. Manual recording ignores speech silence and has a two-minute limit. Typed questions use the same unified answer flow. Cancel discards the active turn. Retry reuses the accepted question after a failed request. Replay reads the latest answer with voice feedback enabled.

Hands-Free Mode is off by default. Enable Hands-Free Mode in Settings to arm the local Sherpa Hey Walklin detector during active camera sessions when the assistant screen is in the foreground and microphone permission is granted. The preference survives restarts. Wake listening stops when the session ends, the app loses supported foreground focus, permission is revoked or another audio interaction begins. Wake detection never starts a camera session from standby. Say Hey Walklin, wait for the listening cue and ask one question. Foreground use is the supported interaction.


Typed, manually recorded and hands-free questions share the authenticated `POST /api/v1/sessions/{session_id}/ask` endpoint. The client sends `{ question, cloud_consent }` and preserves the backend response metadata. Gemini is optional and off by default. Enable Allow Gemini in Settings to permit the Application Backend to send camera images and questions to Gemini. The preference persists across app restarts. Turn it off to withdraw permission for subsequent requests, including retries. Cancel discards the response locally. A request already delivered to the backend may finish there.

## Historical Memory and privacy

Image Retrieval is off by default. The app reads and writes this preference
through the backend's `/api/v1/memory/settings` endpoints. When enabled, users
can ask historical questions from the Memory screen without starting the
camera; responses show backend evidence, UTC timestamps, and confirmed,
uncertain, or no-evidence status. The app does not invent historical JPEG
previews or locations.

The mobile app creates a high-entropy memory secret once and stores it with
the returned owner ID in Android SecureStore. This persistent identity is
scoped to the saved backend URL and survives app restarts and bearer renewal.
The secret is sent only in authenticated memory API headers and new-session
headers; it is not stored in AsyncStorage or placed in URLs, analytics, or
logs. Backend changes are isolated and do not silently replace an existing
identity.

Image Retrieval controls historical search and indexing; turning it off does
not delete stored frames. With real multimedia storage enabled, accepted
sampled camera frames may be persisted as JPEGs with timestamps and owner/session
association, with derived OCR/YOLO evidence. Face blurring is a fallible
privacy safeguard, not anonymization. Retention/deletion is a separate
operational policy; do not clear app storage or delete database/JPEG data to
recover identity.

## Android packaging

Use a disposable short-path checkout on Windows and generate the Android shell from Expo configuration. Provision Sherpa from the pinned archives in an existing cache. Check the provisioning output before compiling. The release Gradle gate requires the Java classes, encoder, decoder, joiner, tokens, keywords and native libraries.

```powershell
npm.cmd ci
py -3.12 modules/walklin-wake-word/provision.py --cache <existing-archive-cache>
$env:EXPO_NO_DOTENV = '1'
Remove-Item Env:EXPO_PUBLIC_API_BASE_URL -ErrorAction SilentlyContinue
npx.cmd expo prebuild --platform android --no-install
Set-Location android
.\gradlew.bat :app:assembleRelease "-PreactNativeArchitectures=arm64-v8a" "-Pexpo.android.cmakeObjectPathMax=0"
```

For Expo SDK 58 on Windows, set `expo.android.cmakeObjectPathMax=0` on Gradle (shown above) so CMake uses its Windows platform default rather than generating overlong Ninja paths. The generated release uses the existing debug keystore for internal distribution. Retain that keystore when building an update for an APK signed with the same identity. Check the APK with Android SDK `apksigner verify --print-certs` and `zipalign -c -P 16 -v 4`. Inspect the archive for the JavaScript bundle, ARM64 Sherpa and ONNX Runtime libraries, wake-word models, and the generated network policy.

Android's static network security configuration enables cleartext at the application level so it can reach private IPs entered at runtime. The shared Walklin API transport limits HTTP to literal RFC1918 IPv4 addresses and rejects redirects for both HTTP and HTTPS. Android itself does not enforce the private IP restriction. HTTPS uses normal certificate validation. The separate debug resource preserves Metro access.

For startup problems, check the saved API address, backend health, both Android permissions and the first sampled camera frame. Camera capture can stop when the app leaves the foreground. Wake listening stops when the home screen or Android window loses focus.

## Samsung Galaxy A57 acceptance checklist

### Development build over Wi-Fi

1. In PowerShell, open `mobile/`, install the locked dependencies with `npm.cmd ci`, then set `EXPO_PUBLIC_API_BASE_URL` to the backend machine's reachable LAN URL ending in `/api/v1` and run `npx.cmd expo start --dev-client --lan`.
2. Confirm the Samsung and development computer are on the same Wi-Fi. Install and open the existing Expo development client, then scan the Metro QR code.
3. Pair the phone. Start Assistant and wait for the camera/session to become active.
4. Tap Ask Walklin, speak a question, and tap Stop recording. Confirm the recognized question, backend answer, optional spoken answer and return to Ready. Also try Cancel, Retry and Replay.
5. Submit a typed question and verify it uses the same answer flow without recording.
6. Explicitly enable Hands-Free Mode. Say Hey Walklin, ask one question, and verify that the answer completes before wake listening resumes. Stop the camera session and confirm the wake indicator/listener stops. Background the app and confirm listening stops.
7. Verify cloud consent is off by default. Enable it for one question and confirm the UI reports whether the backend used cloud processing.

Expected: no standby camera activation; no wake listening without an active session and explicit Hands-Free Mode; one answer per question; clear localized status and recovery messages.

### Standalone wireless build

Use the standalone connection steps above, then repeat the assistant checklist while the phone and Maher's laptop share Wi-Fi. Verify that relaunch restores the URL and that a second network address works with the same APK. Keep the web dashboard on the same LAN and verify video, reconnect, session end and revocation. Normal standalone operation uses direct Wi-Fi without USB, ADB reverse, Metro or an Expo server.

Record the APK SHA-256, Android version, network type, exact sanitized error and relevant backend request ID for failures. Do not include bearer tokens or approval codes. Physical recognition, latency, battery, thermal behavior and Samsung acceptance remain unverified until these steps are run on the device.

[Backend integration handoff](BACKEND-HANDOFF.md)
