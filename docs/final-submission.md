# Walklin final submission and installation

This document describes the current integrated system. Use a clean checkout of
the reviewed source revision for the final APK; do not put a developer's LAN
address or runtime secret into the build.

## Architecture summary

The Samsung Android app pairs with the FastAPI Application Backend and
publishes a camera stream over WebRTC. The backend serves authenticated mobile
and dashboard APIs, samples frames into a bounded PostgreSQL multimedia
pipeline, and calls private OCR, YOLO, and STT workers. Historical Memory
associates stored frames with a persistent mobile owner and retrieves evidence
through authenticated memory APIs. OpenCLIP supplies semantic indexing when
available. Gemini is an optional server-side visual-question provider, called
only for an individual request with explicit consent.

The React/Vite dashboard centers authorized live video and keeps the existing
phone linking, approval/rejection, WebRTC recovery, revocation, English/French
labels, and collapsed diagnostics. Live conversation sharing is implemented in the backend with separate phone-controlled consent. The dashboard chatbot UI is not yet connected and remains unavailable. Backend port 8000 is the default;
`-BackendPort` selects another free port without changing PostgreSQL 5433,
OCR 8090, YOLO 8091, STT 8092, dashboard 5173, or Metro 8081.

## User-facing features

- Code-free phone discovery/link request, explicit phone approval/rejection,
  two-utterance voice approval/rejection, and phone-controlled revocation.
- Live camera publishing, authorized dashboard viewing, fullscreen, playback
  recovery, session end, and reconnect.
- Local OCR, YOLO detections, ordinary transcription with the configured
  Whisper model, dashboard voice decisions with the Whisper Small override,
  manual typed/voice questions, voice feedback, and foreground Hey Walklin.
- Per-question Gemini consent, off unless explicitly enabled for that request.
- Image Retrieval setting defaults off and is backend synchronized. Secure
  persistent memory identity survives app restart and bearer renewal. Historical
  questions work without an active camera and show actual evidence, timestamps,
  and uncertainty.
- Sampled JPEG storage, owner/session association, exact-frame OCR/YOLO
  evidence, optional OpenCLIP embeddings, bounded background queues, and
  fail-closed face-blurring processing.

Duplicate phone registration is not part of this release contract; Maher's
persistent installation-identity work remains pending.

## Storage, consent, and privacy

Image Retrieval governs historical search and indexing; it does **not** delete
stored images. With real multimedia storage enabled, accepted sampled camera
frames may be written as JPEGs with capture timestamps and owner/session
association, along with OCR/YOLO evidence. OpenCLIP indexing requires the owner
setting and an available configured worker. Turning retrieval off blocks new
search/indexing but preserves existing frames and embeddings.

The mobile memory secret and owner ID are held in Android SecureStore and sent
only through authenticated memory/session headers. They must never be logged,
placed in URLs, copied to analytics, or moved to AsyncStorage. Face blurring
uses a Haar cascade and fails closed on processing errors, but detection can
miss faces; it is not anonymization. Retention is not automatic user deletion.
Preserve PostgreSQL data and JPEGs. Review and authorize retention separately.

For a genuinely new database only, apply `multimedia/database/schema.sql`,
then migrations 001 through 006 once in filename order. Migration
`006_persistent_memory_identity.sql` adds persistent owners/settings and the
session-owner association. For an existing database, inspect its schema and
migration state first; do not reset it or replay the fresh-install commands.

## Verified Windows runtime

The existing backend runtime is `backend/.venv312`, Python 3.12.10, with
FastAPI, OpenCV 4.10, and psycopg 3.3.9. The hybrid launcher now selects that
environment by default. A fresh installation can create it with:

```powershell
py -3.12 -m venv backend/.venv312
backend/.venv312/Scripts/python.exe -m pip install -r backend/requirements-dev.txt
```

YOLO remains isolated in its own worker environment. Keep Docker/PostgreSQL
credentials, worker tokens, and any Gemini API key in ignored server-side
configuration only. Do not expose environment-file contents in logs.

Start the reviewed hybrid stack on the default backend port:

```powershell
.\scripts\start-hybrid.ps1 -Mode Start -BackendPython .\backend\.venv312\Scripts\python.exe -WithLocalWeb
.\scripts\start-hybrid.ps1 -Mode Status
```

For a host where port 8000 is occupied, use an available port such as 8001:

```powershell
.\scripts\start-hybrid.ps1 -Mode Start -BackendPython .\backend\.venv312\Scripts\python.exe -BackendPort 8001 -WithLocalWeb
```

The launcher prints the current LAN API URL. In the phone's Backend
Connection settings, enter `http://<CURRENT-LAN-IP>:<BACKEND-PORT>/api/v1`.
The URL is a runtime setting; the APK contains no laptop-specific address.

## Standalone Android APK build

Build only from the reviewed source revision, in a short local checkout path.
Use the same Android signing keystore as the Samsung-installed app so Android
can update it in place and preserve SecureStore data. Do not uninstall or clear
app storage. The release Gradle gate requires the pinned Sherpa-ONNX engine and
wake-word model assets; the provisioner verifies their SHA-256 hashes.

From Windows CMD (replace the cache placeholder with the existing trusted
archive cache):

```cmd
cd /d <short-checkout>\walklin\mobile
npm.cmd ci
py -3.12 modules\walklin-wake-word\provision.py --cache <existing-pinned-archive-cache>
set EXPO_NO_DOTENV=1
set EXPO_PUBLIC_API_BASE_URL=
npx.cmd expo prebuild --platform android --no-install
cd android
gradlew.bat :app:assembleRelease -PreactNativeArchitectures=arm64-v8a -Pexpo.android.cmakeObjectPathMax=0
```

Expected artifact:
`mobile/android/app/build/outputs/apk/release/app-release.apk`.
Before distribution, run Android SDK `apksigner verify --print-certs` and
`zipalign -c -P 16 -v 4`; compare the signing certificate with the installed
Samsung app's signing identity. Inspect the APK for its JS bundle, ARM64 Sherpa
and ONNX Runtime libraries, wake-word model assets, and network policy. Record
`Get-FileHash -Algorithm SHA256` output and keep the APK outside Git.

## Wireless Samsung installation

Transfer the APK to the phone using the team's existing local HTTP file server
on the trusted LAN. Open the server's local download URL in Samsung Internet,
download the APK, then open it from Downloads. If prompted, allow Samsung
Internet to install unknown apps for this one installation. Verify the source
and file hash before opening it. Do not use USB, ADB, wireless debugging, or
Metro for a standalone APK install.

Open Walklin, retain the existing app data, and check Settings → Backend
Connection. Save the current reachable backend URL and confirm health. Verify
the same memory identity reconnects; Image Retrieval should remain off until
the user opts in. Follow the Samsung acceptance checklist in
`mobile/README.md` and record the APK SHA-256 with the results.

## Gemini live inference configuration

Gemini is not required for local OCR/YOLO or historical retrieval. To perform
a real cloud inference test:

1. Obtain a Gemini API key from Google AI Studio for an account/project with
   billing/quota and an image-capable model available.
2. Ensure the backend Python environment has `backend/requirements.txt`
   installed (`google-genai` is declared there).
3. Set these values in the ignored server-side `docker/.env.docker` (never in
   `mobile/.env`, Vite variables, APK config, or screenshots):

   ```text
   WALKLIN_VLM_PROVIDER=gemini
   WALKLIN_GEMINI_MODEL=<available-image-capable-model-id>
   GEMINI_API_KEY=<secret>
   ```

4. Start the backend with that environment. From the phone, enable Gemini
   consent for one non-sensitive visual question only. A successful provider
   response should report `provider=gemini` and `cloud_used=true`; consent-off
   requests must not upload an image to Gemini.

Model availability varies by account and can change. The development-verified
`gemini-3-flash-preview` is an example only; confirm that it is still available
to the selected account before testing. Never print the key or camera content.

## Verification snapshot and final checklist

Final acceptance automation (2026-12-01): backend regression 344 passed and
1 opt-in PostgreSQL test skipped; the coordinator PostgreSQL integration was
separately run against a disposable database and passed 1/1. Frontend root
suite 166 passed, client integration 60 passed, mobile suite 18 passed, and
web suite 2 passed. Mobile/web TypeScript, mobile/web lint, web production
build, PowerShell launcher parsing, and `git diff --check` passed. The local
dashboard browser check had no console errors or 390px overflow and showed
the backend connected. The browser run did not include a connected phone.

Final acceptance checklist:

- [x] Dashboard visual review (approved by project owner).
- [x] Build contains the latest reviewed mobile source and signed identity
      matches the installed Samsung app.
- [x] Owner installed the final APK, confirmed application launch, and
      verified backend connectivity.
- [ ] Camera streaming, dashboard linking/authorization, AI, voice, wake-word,
      and Historical Memory workflows verified on the final APK.
- [ ] TalkBack labels, focus order, control activation, and status announcements
      physically checked.
- [ ] Phone linking, touch/voice decisions, revocation, WebRTC, fullscreen and
      playback recovery work.
- [ ] OCR, YOLO, ordinary Whisper, manual voice, voice feedback, and Hey Walklin
      wake/reactivation work.
- [ ] Image Retrieval remains off by default; verify opt-in settings, historical
      retrieval across a stopped camera, confirmed/uncertain/no-evidence cases,
      and automatic YOLO evidence persistence.
- [ ] Test a real Gemini inference only if the rubric requires it and valid
      account credentials/model access are available.
- [ ] Record APK hash, Android version, backend port, test outcomes, and
      sanitized failures. Keep secrets, recordings, generated artifacts, and
      database contents out of the submission archive.

## Windows CMD quick start

From a fresh checkout (run once for first-use configuration):

```cmd
cd /d <checkout>\walklin
py -3.12 --version
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\setup-local.ps1
```

Edit only the ignored `docker\.env.docker` and `multimedia\.env` files using
local values. Do not put credentials in command history or phone configuration.
For a new database, use the Fresh Database section above; do not run migrations
on the existing Walklin database.

Install declared backend dependencies only when the environment is not already
prepared:

```cmd
py -3.12 -m venv backend\.venv312
backend\.venv312\Scripts\python.exe -m pip install -r backend\requirements-dev.txt
```

Start the current Walklin setup on 8001 while another local application owns
8000; 8000 remains the normal project default:

```cmd
cd /d <checkout>\walklin
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\start-hybrid.ps1 -Mode Start -BackendPython backend\.venv312\Scripts\python.exe -BackendPort 8001 -WithLocalWeb
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\start-hybrid.ps1 -Mode Status -BackendPort 8001
```

To start on the default port instead, omit `-BackendPort 8001`. To stop only
Walklin, run `...start-hybrid.ps1 -Mode Stop -BackendPort 8001`; never stop
MovieDiscovery or run `docker compose down -v`. Find the laptop's current LAN
IPv4 with `ipconfig`, then save `http://<current-lan-ip>:8001/api/v1` in Walklin
Settings. Permit Python and the selected backend port on the trusted Private
Windows network only. Keep OCR 8090, YOLO 8091, STT 8092 and PostgreSQL 5433
unchanged for this hybrid setup.

## Submission reproducibility note

The official instructor rubric was not present in the accessible repository
materials. The requirements traceability file maps implementation to the
professor feedback and team requirements available in this checkout; it does
not claim unverified rubric compliance.
