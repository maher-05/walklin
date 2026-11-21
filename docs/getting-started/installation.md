# Getting started on Windows

This guide is for a new checkout. It does not assume that virtual
environments, Docker images, model weights, database volumes, or Samsung
development builds already exist.

## 1. Clone and inspect prerequisites

~~~powershell
git clone <repository-url> walklin
cd walklin
py -3.11 --version
node --version
npm --version
docker version
docker compose version
~~~

Docker Desktop must be running. Use Python 3.11 for all Python environments.
The native mobile app requires an Expo development client because it uses
react-native-webrtc; Expo Go is not supported.

## 2. Prepare local configuration

~~~powershell
Copy-Item docker/.env.docker.example docker/.env.docker
Copy-Item multimedia/.env.example multimedia/.env
Copy-Item mobile/.env.example mobile/.env
~~~

Edit the ignored files. Set a long random WALKLIN_AI_ENGINE_TOKEN, the
existing PostgreSQL password, and (only if needed) GEMINI_API_KEY and an
account-available image model. Never commit either copied file.

## 3. Install Windows-side dependencies

The recommended hybrid workflow needs Windows Python environments for FastAPI
and YOLO. Docker supplies OCR and STT.

~~~powershell
py -3.11 -m venv backend/.venv
backend/.venv/Scripts/python.exe -m pip install -r backend/requirements-dev.txt
py -3.11 -m venv ai_engine/.venv_detection
ai_engine/.venv_detection/Scripts/python.exe -m pip install -r ai_engine/requirements-detection.txt
~~~

Do not merge these environments. Do not install model packages into the
backend environment. If running the all-Windows fallback, prepare
ai_engine/.venv and ai_engine/.venv_stt using the requirements listed in the
root README.

## 4. Prepare the YOLO checkpoint

The hybrid launcher requires ai_engine/models/yolo26n.pt. Obtain the
project-approved checkpoint from its trusted distribution or team handoff,
place it at that exact path, and verify it:

~~~powershell
Test-Path ai_engine/models/yolo26n.pt
Get-Item ai_engine/models/yolo26n.pt | Select-Object Length,FullName
~~~

Weights are runtime artifacts and are intentionally not committed. Do not
download an unverified replacement.

## 5. Initialize a new PostgreSQL database

Only do this section when no Walklin database volume/data exists. Start Docker
with the same ignored configuration used by the application:

~~~powershell
docker compose --env-file docker/.env.docker -f multimedia/docker-compose.yml up -d postgres
docker inspect walklin-postgres --format '{{.State.Health.Status}}'
~~~

Apply the schema once:

~~~powershell
Get-Content multimedia/database/schema.sql -Raw |
  docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
~~~

Apply migrations in order, once each:

~~~powershell
Get-ChildItem multimedia/database/migrations/*.sql | Sort-Object Name | ForEach-Object {
  Get-Content $_.FullName -Raw |
    docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
}
~~~

Migrations 001--005 add frame timestamp uniqueness, OCR uniqueness, object
uniqueness, OpenCLIP uniqueness, and the retention deletion queue. Migrations
001--004 stop on duplicate data; investigate before proceeding. Migration 005
is additive. Do not use this sequence against an existing production volume
without checking which constraints/tables already exist.

## 6. Prepare the native mobile client

~~~powershell
cd mobile
npm.cmd ci
npx.cmd expo start --dev-client --port 8081
~~~

Build/install the existing native development client through the team's
approved Expo/Android workflow before the first phone test. Do not use Expo
Go. If you have an Android SDK and USB debugging configured, a local build can
be started with `npx.cmd expo run:android`. Otherwise use the committed EAS
development profile (requires an Expo/EAS account) with
`npx.cmd eas-cli build --profile development --platform android`, install the
resulting APK on the Samsung device, and then start Metro. The phone and
laptop must be on the same private network.

## 7. First hybrid startup

From the repository root:

~~~powershell
.\scripts/start-hybrid.ps1 -Mode Start
.\scripts/start-hybrid.ps1 -Mode Status
~~~

If multiple physical adapters are present, pass -LanIp <address>. Verify the
printed health URLs and open http://localhost:5173. The manager will build
missing Docker images; initial OCR/STT model downloads can take time.

## 8. Pair and verify

Use the existing phone pairing flow, link the dashboard, start a session, and
confirm moving video before testing AI. The Samsung API base is
http://<LAN-IP>:8000/api/v1. Test local OCR/YOLO/transcription first; enable
Gemini consent explicitly for a cloud visual question.

## 9. Daily startup and safe stop

After first-time setup, edit no files for normal startup:

~~~powershell
.\scripts/start-hybrid.ps1
.\scripts/start-hybrid.ps1 -Mode Status
.\scripts/start-hybrid.ps1 -Mode Stop
~~~

Stop the application services before shutting down Docker. Never use
docker compose down -v; it removes the PostgreSQL volume. Existing sessions
are in memory and end when FastAPI stops.
