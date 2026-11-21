# Hybrid Docker development

Hybrid mode is the recommended tested development topology for Samsung work.

| Component | Location | Port |
| --- | --- | ---: |
| PostgreSQL/pgvector | Docker, existing multimedia Compose project | host 5433 |
| PaddleOCR | Docker | 8090 |
| Faster-Whisper | Docker | 8092 |
| React/Vite dashboard | Docker | 5173 |
| YOLO26n | Windows isolated environment | 8091 |
| FastAPI/WebRTC | Windows backend environment | 8000 |
| Expo Metro | Windows/mobile directory | 8081 |

The Docker services use the existing multimedia network and PostgreSQL volume.
The hybrid manager does not recreate the database or delete JPEGs.

## Configuration and startup

~~~powershell
Copy-Item docker/.env.docker.example docker/.env.docker
# Edit the ignored file with the existing DB password, token, and optional Gemini settings.
.\scripts/start-hybrid.ps1
.\scripts/start-hybrid.ps1 -Mode Status
.\scripts/start-hybrid.ps1 -Mode Restart
.\scripts/start-hybrid.ps1 -Mode Stop
~~~

Use -LanIp 192.168.x.x when the laptop has multiple physical adapters. The
script starts/reuses PostgreSQL, OCR, STT, and web in Docker, then starts
Windows YOLO, FastAPI, and Expo Metro. It checks ports and refuses unknown
owners; it never kills an unrelated Python or Node process. If PowerShell
execution policy blocks the script:

~~~powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts/start-hybrid.ps1
~~~

Do not run start-walklin.ps1 at the same time.

## Networking and proxy

The Docker dashboard proxies API requests to
http://host.docker.internal:8000. Open http://localhost:5173. The phone uses
the printed http://<LAN-IP>:8000/api/v1 URL. Only FastAPI is LAN-facing in
phone mode; OCR, YOLO, and STT bind to localhost. Windows Firewall may require
a private-network rule for TCP 8000; the launcher does not create one.

## Health checks and logs

~~~powershell
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker ps
Invoke-WebRequest http://127.0.0.1:8090/docs
Invoke-WebRequest http://127.0.0.1:8092/docs
Invoke-WebRequest http://127.0.0.1:5173
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker logs -f ocr stt web
~~~

Health checks prove HTTP transport and process readiness, not model inference or
WebRTC RTP. YOLO and FastAPI readiness are shown by the hybrid manager.

## Caches and maintenance

Named volumes cache PaddleX, Torch, and Hugging Face models. The YOLO checkpoint
is mounted read-only from ai_engine/models/yolo26n.pt. Initial builds and first
model loads can be large and slow. The CPU-only YOLO Docker image is unfinished:
PyTorch's official CPU-wheel selection still needs validation against the
Ultralytics image, so hybrid Windows YOLO remains the supported path.

Inspect before maintenance:

~~~powershell
docker volume ls
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker ps
~~~

Use docker compose stop for application services. Never use docker compose
down -v, prune commands, or volume deletion during normal development.

## Full Compose profile (experimental)

The full profile containerizes FastAPI/WebRTC and uses Compose service names:

~~~powershell
$env:WALKLIN_BACKEND_PROXY_TARGET = 'http://backend:8000'
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker --profile full up -d --build postgres ocr yolo stt backend web
~~~

It publishes TCP/UDP 8000, but Docker Desktop NAT and aiortc ICE candidates
can prevent physical media. Treat this profile as experimental until a real
Samsung session shows increasing RTP, backend frame statistics, and persisted
frames.
