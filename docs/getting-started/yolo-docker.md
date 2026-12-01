# Walklin YOLO in Docker (hybrid Windows development)

## Architecture

The normal hybrid launcher now uses:

| Component | Runtime | Host access |
| --- | --- | --- |
| PostgreSQL | Docker | 127.0.0.1:5433 |
| PaddleOCR | Docker | 127.0.0.1:8090 |
| **YOLO26n** | **Docker, CPU-only** | **127.0.0.1:8091** |
| Faster-Whisper | Docker | 127.0.0.1:8092 |
| Application Backend / WebRTC camera | Windows Python | 0.0.0.0:8000 |
| Expo Metro (optional, dev client only) | Windows Node | 8081 |

Only the backend's existing detection engine call changes location; its
`WALKLIN_DETECTION_ENGINE_URL=http://127.0.0.1:8091/v1/detect`, JSON contract,
and `X-Walklin-Engine-Token` authentication remain unchanged.

The Docker worker uses the same trusted local
`ai_engine/models/yolo26n.pt` checkpoint as the former Windows worker.
It is mounted read-only, never downloaded in the container. The checkpoint
is excluded from the Docker image build context. Keep its model file on the
Windows host. CPU-only PyTorch wheels are pinned in `docker/Dockerfile.yolo`
independently of the Windows-only detection requirements.

## First-time build

Use PowerShell from the **repository root**, with Docker Desktop running
Linux containers. Stop an active Samsung camera session before restarting the
backend; bearer tokens are in-memory and the phone may need pairing again.

```powershell
git pull --ff-only origin feature/maher-backend-ai

# Verify the existing model is present; never download an untrusted .pt file.
Test-Path .\ai_engine\models\yolo26n.pt

# Stop tracked Windows services and the old Docker workers (preserves PostgreSQL data).
.\scripts\start-hybrid.ps1 -Mode Stop

# Build the container once. The PyTorch CPU dependencies can be large.
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker build yolo

# Standalone Samsung APK: Docker YOLO by default, no Metro.
.\scripts\start-hybrid.ps1 -Mode Start

# Only when testing with an Expo development client:
# .\scripts\start-hybrid.ps1 -Mode Restart -WithMetro
```

If a stale Windows YOLO process still listens on port 8091 (for example,
after an older launcher crashed and lost its state), the launcher refuses to
kill that untracked process. Close the old YOLO terminal after confirming
its identity, then retry. Do not indiscriminately `taskkill` port owners.

## Metro and Samsung APKs

If you installed the **standalone APK**, JavaScript is bundled in the app.
There is no need to run Expo Metro on the laptop; it no longer launches by
default. Keep the Samsung and backend on the same Wi-Fi and configure the
backend LAN API URL in the app's connection settings.

If using a **development client build** for live JavaScript development,
enable Metro explicitly with:

```powershell
.\scripts\start-hybrid.ps1 -Mode Restart -WithMetro
```

To test the dashboard from the current checkout, add `-WithLocalWeb`. The
launcher stops the Compose web service and serves the local Vite app at
`http://127.0.0.1:5173` using the selected Windows backend port. The local web
dependencies must already be installed. The Compose image remains available
for the default workflow.

```powershell
.\scripts\start-hybrid.ps1 -Mode Restart -WithMetro -WithLocalWeb
```

The backend launcher uses the verified Python 3.12 environment at
`backend/.venv312` by default. Pass `-BackendPython <path-to-python.exe>` only
when deliberately selecting another Python 3.12 backend environment.

The backend defaults to port 8000. If another app uses it, choose a free
port with `-BackendPort`. From Windows CMD at the repository root, run:

```cmd
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\start-hybrid.ps1 -BackendPython backend\.venv312\Scripts\python.exe -BackendPort 8001 -WithLocalWeb
```

Replace the example LAN IP with your laptop's address. Use the printed
Samsung API URL in **Settings → Backend Connection** on the phone. For
`Restart`, repeat the command with `-Mode Restart` and the same startup
options. `Stop` and `Status` can use `-BackendPort 8001` explicitly or use
the port of the tracked backend automatically.

This still defaults to Dockerized YOLO. You can combine it with
`-YoloRuntime Windows` if the Docker YOLO image is not ready. The `Stop`
command cleans up Metro if it was launched previously.

`-YoloRuntime Windows` is an **explicit fallback**: it deliberately
starts the old Windows Python detection worker. To use containerized YOLO,
run `-Mode Restart` or specify `-YoloRuntime Docker`, after building
the Docker image.

## Verify

```powershell
.\scripts\start-hybrid.ps1 -Mode Status
Invoke-RestMethod http://127.0.0.1:8091/health
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health

# If Docker YOLO did not initialize, inspect the reason:
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker logs --tail=100 yolo
```

Expected YOLO health reply is
`{"status":"ok","model":"yolo26n","device":"cpu"}`.
The `/health` route **loads the checkpoint**, unlike `/docs`.
It does not prove that a real image successfully detects an object. For
end-to-end confirmation, start an authenticated Samsung camera session,
turn Gemini consent OFF, and ask **"What objects do you see?"**. Check the
answer and `provider=local_yolo` where available.

The Docker port is bound to loopback, not the LAN. The API continues to
enforce the shared private worker token. The backend and mobile are not
required to run inside the YOLO container.

## Restart and stop

```powershell
.\scripts\start-hybrid.ps1 -Mode Restart
.\scripts\start-hybrid.ps1 -Mode Stop
.\scripts\start-hybrid.ps1 -Mode Status
```

`Stop` stops YOLO/OCR/speech/web Compose services and only Windows
processes recorded as owned in the hybrid state file; it preserves the
PostgreSQL container and named database/model caches. `Restart` stops
those and then brings them back.

When model code or Docker dependencies change, rebuild intentionally:

```powershell
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker build yolo
.\scripts\start-hybrid.ps1 -Mode Restart
```

## Windows fallback (no new YOLO image required)

If the container has a build or inference compatibility problem, temporarily
return to the existing Windows detection venv:

```powershell
.\scripts\start-hybrid.ps1 -Mode Restart -YoloRuntime Windows
```

For Docker again:

```powershell
.\scripts\start-hybrid.ps1 -Mode Restart -YoloRuntime Docker
```

Windows mode still requires
`ai_engine/.venv_detection/Scripts/python.exe`. Docker mode does not.
Switch runtimes using **Restart** so one process cannot silently occupy the
other runtime's port. Stop/Status work in either mode.

## Troubleshooting

- **Missing image / no build**: run the first-time `docker compose ... build yolo` command before Start. The launcher deliberately uses `--no-build` to avoid surprise package downloads.
- **Port 8091 occupied**: inspect the legacy Windows worker and close it if it is no longer tracked; do not destroy unrelated processes.
- **Unhealthy container**: check `logs yolo`, checkpoint path, Docker Desktop memory and CPU availability; verify `yolo26n.pt` is a valid checkpoint.
- **Docker image builds but no detections**: check `/health`, then an authenticated request from the Samsung. Keep Gemini consent OFF to isolate local YOLO; fall back to Windows while investigating.
- **GPU**: this path is deliberately CPU-only, consistent with the existing worker. GPU acceleration requires a separate tested runtime and Docker GPU setup.
