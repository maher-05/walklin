# Walklin Phase 7.5 — Samsung smoke test

Use a trusted Wi-Fi network that allows connections between the test laptop and
phone. Use a Walklin Android development build with the project's native
modules. Use the existing build if its native dependencies match this checkout.
Transcription requires Expo SDK 58 FileSystem support. Run `npm.cmd ci` in
`mobile` before starting Metro.
If a build is needed, the `development` profile in `mobile/eas.json` creates an
installable Android APK. An authorized Expo project member can run
`npx eas-cli@latest build --platform android --profile development` from
`mobile`. [Expo development builds](https://docs.expo.dev/develop/development-builds/use-development-builds/).

## Start the laptop services

Use the [Windows setup](../README.md#fresh-installation-windows-powershell) to install the backend
and worker requirements into their own environments. For this smoke test,
set multimedia mode to `disabled` as shown below. This exercises live
streaming and AI with in-memory samples.

The [repository setup](../README.md#fresh-installation-windows-powershell) creates the worker
environments. PaddleOCR needs readable cached or downloadable
`PP-OCRv5_mobile_det` and `latin_PP-OCRv5_mobile_rec` models. Put the official
YOLO26n weights in `ai_engine/models/yolo26n.pt` or set
`WALKLIN_DETECTION_MODEL_PATH` to an absolute local path. Faster-Whisper needs
the multilingual `base` checkpoint. To warm its cache, run the following in
the server PowerShell before starting the workers. Keep the same `HF_HOME`
in the worker environment.

```powershell
$env:HF_HOME = Join-Path (Get-Location) 'ai_engine\.venv_stt\hf-cache'
& .\ai_engine\.venv_stt\Scripts\python.exe -c "from faster_whisper.utils import download_model; download_model('base')"
```

The default launcher binds the application server to loopback. Use this
LAN workflow for a phone on a separate device. Run from the repository root
and set `$lan` to the Wi-Fi adapter IPv4 shown by `ipconfig`. The private
workers listen only on loopback.

```powershell
$root = (Get-Location).Path
$lan = Read-Host 'Laptop Wi-Fi IPv4'
$env:WALKLIN_MULTIMEDIA_MODE = 'disabled'
$env:PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT = 'False'
$env:WALKLIN_AI_ENGINE_URL = 'http://127.0.0.1:8090/v1/ocr'
$env:WALKLIN_DETECTION_ENGINE_URL = 'http://127.0.0.1:8091/v1/detect'
$env:WALKLIN_STT_ENGINE_URL = 'http://127.0.0.1:8092/v1/transcribe'
$workerKey = [byte[]]::new(32)
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $random.GetBytes($workerKey) } finally { $random.Dispose() }
$env:WALKLIN_AI_ENGINE_TOKEN = [Convert]::ToBase64String($workerKey)
$env:WALKLIN_DETECTION_ENGINE_TOKEN = $env:WALKLIN_AI_ENGINE_TOKEN
$env:WALKLIN_STT_ENGINE_TOKEN = $env:WALKLIN_AI_ENGINE_TOKEN

function Start-WalklinTestJob($name, $python, $directory, $app, $bind, $port) {
  $exe = (Resolve-Path -LiteralPath (Join-Path $root $python) -ErrorAction Stop).Path
  Start-Job -Name $name -ArgumentList $exe, (Join-Path $root $directory), $app, $bind, $port -ScriptBlock {
    param($exe, $dir, $app, $bind, $port)
    & $exe -m uvicorn $app --app-dir $dir --host $bind --port $port
  }
}

$jobs = @(
  Start-WalklinTestJob walklin-ocr 'ai_engine\.venv\Scripts\python.exe' ai_engine 'app:app' 127.0.0.1 8090
  Start-WalklinTestJob walklin-yolo 'ai_engine\.venv_detection\Scripts\python.exe' ai_engine 'detection_worker:app' 127.0.0.1 8091
  Start-WalklinTestJob walklin-stt 'ai_engine\.venv_stt\Scripts\python.exe' ai_engine 'stt_worker:app' 127.0.0.1 8092
  Start-WalklinTestJob walklin-api 'backend\.venv312\Scripts\python.exe' backend 'app.main:app' $lan 8000
)
Invoke-RestMethod "http://${lan}:8000/api/v1/health"
Receive-Job -Name walklin-api -Keep
```

On the Phase 7.5 Windows checkout, the existing
`backend\.venv312\Scripts\python.exe` was used for the backend and PaddleOCR
in separate processes, and `ai_engine\.venv_detection\Scripts\python.exe` for YOLO.
Use those interpreter paths in the command above if using the same prepared
checkout and the dedicated OCR/YOLO environments are still absent. An
optional worker can be omitted to test the available features. Startup and
health checks confirm HTTP transport. The first inference loads the model.
If the first OCR call times out, wait for the worker to finish before retrying.

The development backend prints the current six-digit pairing code locally.
Use the newest code because successful pairing rotates it. If the code
expires before pairing, restart the backend job to generate a new one.
Restarting invalidates existing in-memory pairing and sessions.

In a second PowerShell window from the repository root, replace the sample
address with the same laptop Wi-Fi IPv4 and start Metro.

```powershell
Set-Location mobile
$env:EXPO_PUBLIC_API_BASE_URL = 'http://192.0.2.10:8000/api/v1'
npx.cmd --no-install expo start --dev-client --lan
```

Allow the Application Backend and Metro through the laptop firewall on the
private network if needed. The workers need no phone-facing firewall rule.
When testing is over, stop Metro with Ctrl+C and run
`$jobs | Stop-Job; $jobs | Remove-Job` in the service terminal.

## Start the web dashboard

From the repository root, open a third PowerShell window. Enter the same
laptop Wi-Fi IPv4 used for the backend.

```powershell
Set-Location web
npm.cmd ci
$lan = Read-Host 'Laptop Wi-Fi IPv4'
$env:WALKLIN_BACKEND_PROXY_TARGET = "http://${lan}:8000"
npm.cmd run dev -- --host 0.0.0.0
```

Use the URL printed by Vite. If port 5173 is occupied, Vite can choose
another port. Leave `VITE_API_BASE_URL` unset to use the same-origin
`/api/v1` proxy. If Vite reports `ECONNREFUSED 127.0.0.1:8000` while the
backend is bound to Wi-Fi, set the proxy target as above and restart Vite.
Pair the dashboard using the latest unused server pairing code, generate a
dashboard approval code, and preview and approve that code on the phone.
The browser should then discover the phone session. Open live video,
check fullscreen, and revoke access from the phone while playback is active.
Verify that playback stops and the browser can no longer reconnect.

## Configure optional visual reasoning

Gemini runs through the Application Backend. Install
`backend/requirements.txt` in the same Python environment that starts
`app.main:app`. It includes `google-genai>=1.0,<2.0`. Use a Gemini API
key from the project in Google AI Studio and a Gemini API model that
accepts image input and supports `generateContent` for that project.
Walklin requires an explicit model ID. Check the provider's catalog and
your account availability before choosing it. [API key setup](https://ai.google.dev/gemini-api/docs/api-key) · [Model catalog](https://ai.google.dev/gemini-api/docs/models) · [Image input](https://ai.google.dev/gemini-api/docs/image-understanding)

Set these variables in the service PowerShell **before** starting the
backend job. Inject the key with a secret manager or use this masked prompt.

```powershell
$env:WALKLIN_VLM_PROVIDER = 'gemini'
$env:WALKLIN_GEMINI_MODEL = Read-Host 'Image-capable Gemini API model ID'
$secret = Read-Host 'Gemini API key' -AsSecureString
$env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
Remove-Variable secret
```

Gemini needs no local worker process. The backend needs outbound HTTPS to
Google and a key with quota for the configured model. Keep the key out of
client environment variables, shell history, screenshots, and logs. Clear
the shell copy with `Remove-Item Env:GEMINI_API_KEY` when testing ends.
The visual question route uses local OCR or YOLO when it skips Gemini or
the Gemini request fails.

`GET /api/v1/health` checks the Application Backend only. The private AI
workers have no inference-readiness health routes. For Gemini, check model
access without sending camera data from the service shell using the same
backend interpreter.

```powershell
$backendPython = '.\backend\.venv312\Scripts\python.exe'
& $backendPython -c "import os; from google import genai; client = genai.Client(api_key=os.environ['GEMINI_API_KEY']); print(client.models.get(model=os.environ['WALKLIN_GEMINI_MODEL']).name)"
```

Use the LAN smoke test's consent-off and consent-on device steps to verify
actual inference. For each submitted Gemini request Walklin sends one
recent JPEG, the question, and a prompt requesting the session language.
Use a non-sensitive scene. No frame is sent without consent for that
specific request. Grounded object questions and OCR use the private workers.

| Visual response | What to check |
| --- | --- |
| 200 local fallback | Without consent, the backend uses local perception only. If a consented Gemini request fails, it attempts local fallback once. Check `cloud_used` and `fallback_reason`. |
| 503 unavailable | Local inference is unavailable. If Gemini was also attempted, check SDK installation, key permissions and the model ID. See the backend's sanitized diagnostic class. |
| 502 inference error | Inspect local worker and application logs for the failed operation. |
| 429 busy or rate limited | Let the current request finish or check provider quota before resubmitting with consent. |
| 504 timeout | Wait before submitting again. The backend gives Gemini up to 45 seconds and local fallback up to 20 seconds. The app waits 70 seconds. A timed-out operation may still be running. |

## On the Samsung phone

1. Join the same Wi-Fi as the laptop. In the phone browser open
   `http://<laptop-ip>:8000/api/v1/health` and check for the JSON health
   response. Install or open the current Walklin development APK, then scan
   Metro's QR code and open the link in Walklin.
2. Tap **Pair your phone**, enter the current six-digit backend code, and pair.
   In **Settings**, choose **English** and enable voice feedback. Return to
   **Assistant**, tap **Start assistant**, and allow camera access. Wait for
   the live preview and active status.
3. Hold a well-lit printed `WALKLIN 123` sign steady in the rear camera.
   Under **Camera AI**, tap **Read camera text**. Verify the displayed text
   and English reading. Point at a blank wall and check the no-text state.
4. Put a cup or laptop in view. Tap **Detect objects** and check the label
   and confidence are reachable. Tap **Describe detected objects**.
   Submit `What objects do you see?` and `What do you see?` separately via
   **Ask about objects or text**. Expect labels from the latest YOLO sample
   at confidence 0.5 or above, or an empty or low-confidence result.
5. If Gemini was set up, type `Describe this scene` and submit once with
   **Allow Gemini for this request** off. Verify any returned answer has
   `cloud_used=false`.
   Turn it on, tap **Ask the visual model**, and confirm the answer and
   Gemini indication. Verify the switch resets. Enable consent again and
   tap **Describe the scene with the visual model**. Use a non-sensitive
   test scene for these calls. With consent off, ask a supported object or
   text question to verify the local fallback.
6. Tap **Open recording tools**, **Start recording**, and allow microphone
   access. Say “What objects do you see?” then tap **Stop recording**.
   Close the tools. Tap **Transcribe recording**, verify the transcript,
   then tap **Use transcript as question**. Edit the draft and tap
   **Ask about objects or text**. Verify an answer arrives after submission.
7. Tap **Stop assistant**. Under **Settings**, choose **Français**, then
   start a new session so the server uses French. Repeat OCR with
   `ÉCOLE OUVERTE` and record “Décris les objets devant moi.” Verify French
   reading, transcript, and feedback. Pause or stop local audio playback
   before checking automatic speech. Disable voice feedback and verify the
   recognized text still appears silently. Submit `Quels objets voyez-vous ?`
   and `Que vois-tu ?` through the grounded question action. Verify detected
   labels and French wording. Unknown label translations retain the model's label.
8. In Samsung **Settings → Accessibility → TalkBack**, enable TalkBack.
   Return to Walklin, swipe through the AI controls, and double-tap the
   focused control to activate it. Check focus labels, the Gemini switch,
   processing and errors, recognized text, and detection confidence.
9. Start a slower request and tap **Cancel waiting** before it completes.
   Verify no late result or speech. Repeat while stopping the assistant or
   sending it to the background. Start a new session and check that the old
   result does not appear.

## Physical Samsung results reported for Phase 7.5

These are observations from the physical run and the follow-up Samsung
regression on local commit `2902c93` (published as `b1cf41f`). The
Application Backend was restarted from that implementation before the
follow-up.

| Status | Physical coverage |
| --- | --- |
| Passed | API connectivity; camera and microphone permissions; English and French PaddleOCR and text-to-speech; YOLO cup, dining table, TV, and chair detection; detected-object descriptions. |
| Passed | Local audio recording; English and French Faster-Whisper transcription; using a transcript as a question; French UI. |
| Passed | Browser authentication; phone approval and session discovery; Samsung-to-browser WebRTC with smooth playback and acceptable latency; fullscreen; dashboard access revocation from the phone. |
| Passed on follow-up | All five grounded object regression checks below. |
| Consent and unavailable-service handling passed | Visual requests returned 403 without consent and 503 after consent. Gemini live inference remains unavailable because the provider is unconfigured. |
| **NOT TESTED** | TalkBack was intentionally skipped. |

| Follow-up Samsung check | Result |
| --- | --- |
| `What objects do you see?` | Passed |
| `What do you see?` | Passed |
| `Quels objets voyez-vous ?` | Passed on retest. The first response appeared in English. A subsequent response in the same reported French session was French. |
| `Que vois-tu ?` | Passed |
| Blank wall after laptop detection | Passed. The result was « Je ne détecte aucun objet. » The earlier laptop detection was not reused. |

Both French prompts ultimately returned « Je peux détecter : ordinateur
portable. »

### Initial English response in the French session

The phone loads its saved language asynchronously and captures the
selected language when Start is tapped. The backend stores it on the
session and uses that value to format every grounded answer. Starting
with a stale English preference, or changing only the interface language
while an English session is open, could explain an English response.
Either condition would keep responses English for that backend session.
The request code targets the active session, clears the last result on
submission, and ignores late results for a superseded session. A stale
camera frame can affect detections, but the response language comes from
the session. No correlated request or session metadata was captured for
the anomalous response, so its cause remains unconfirmed.

If it recurs, note the time and selected language at Start. Compare the
session creation response and each question response for session ID and
`language`, and note the question response's `request_id`. Keep tokens,
recordings and camera content out of the diagnostic record.

## Troubleshooting and remaining checks

- **Transcription language.** The session language is captured at Start,
  forwarded as `en` or `fr`, and supplied to Faster-Whisper with
  `task="transcribe"`. It is a forced input language. Speech in the other
  language can produce an unreliable or translation-like result. Stop and
  start a session after changing the preference. Use matching spoken
  language for each test.
- **YOLO first-request timeout.** The API gives detection and its worker
  transport 20 seconds. The client waits up to 25 seconds for object and
  grounded-question requests. YOLO lazily loads the model on the first
  request. A previous local benchmark measured 4.71 seconds cold and
  0.12–0.16 seconds warm, so the original 504's exact cause is unconfirmed.
  Detection later passed on the phone. A timed-out inference can keep the
  worker busy. Wait for it to finish before retrying once. Capture matching
  API and worker logs if 504 or 429 recurs.
- **Transcription stopped before HTTP.** The earlier Expo SDK 58 multipart
  failure was reproducible and fixed with a file-backed upload. Check for
  `POST /api/v1/sessions/{session_id}/transcribe` in the backend logs and
  the `[Walklin transcription]` stage in React Native DevTools. The client
  allows 60 seconds including upload. The backend worker call has a
  45-second transport timeout. Faster-Whisper loads the model on first use,
  so cache the checkpoint before testing. Retry manually once if the worker
  has finished and the session is still active.
- **Pairing.** Use the newest unused pairing code within 10 minutes. Phone
  and browser pairing rotate the code. If the current code has expired,
  restart the development API with the team's agreement. This clears
  in-memory tokens, sessions, and links. Pair and approve the dashboard
  again. A detection 504 is handled as a timeout and preserves pairing.

All five required Samsung regression checks passed. The one-off French
language observation remains open for follow-up if it recurs. Gemini live
inference and TalkBack are documented non-blocking limitations for the
current Phase 7.5 test scope. Merge requires project approval.

## Automated regression review

| Check | Result |
| --- | --- |
| Frontend and cross-client tests | 97 passed |
| Backend pytest | 76 passed, 1 skipped (opt-in Docker PostgreSQL integration) |
| Backend compatibility | 6 passed after updating two legacy tests to obtain phone approval. Both verify dashboard access is denied before approval. |
| Mobile and web lint, mobile and web TypeScript | Passed |
| Production dashboard and Android JavaScript export | Passed. Android export produced a Hermes bundle, which still requires a development APK for device testing. |

On the Windows review machine, pytest could not enumerate its default
`%TEMP%\pytest-of-user` directory, and using the existing repository
`.pytest_cache` as the parent for a new base directory also returned access
denied. This affected `tmp_path` fixture setup. Run with a new workspace
path to avoid touching shared or previously created test directories.

```powershell
Set-Location backend
$testTemp = Join-Path $PWD ('pytest-samsung-' + [guid]::NewGuid())
& .\.venv312\Scripts\python.exe -m pytest -q --basetemp $testTemp -rs
```

Use the backend interpreter installed in your checkout. Each invocation
gets a fresh path because pytest clears a supplied `--basetemp` directory
if it already exists.

## Local and published Git history

The direct Git client could not authenticate to the private repository.
The GitHub connector published equivalent commits with different commit
metadata. The tested local `2902c93` and published `b1cf41f` have the
same tree, `cec33271c63c83b2cc23e4d39ee3c84e23b8eda9`. Use the published
`mario/phase7-ai-frontend` branch for review and merge. Once Git access
is restored, fetch and use a fresh checkout or worktree of the published
branch if you need local history to match. The existing local branch can
be retained as a record of the Samsung run.
