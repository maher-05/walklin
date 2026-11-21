# Troubleshooting

Inspect before changing state. Preserve Docker volumes, JPEGs, credentials,
and unknown processes.

## Ports and ownership

Check ports:

~~~powershell
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object LocalPort -in 8000,8081,8090,8091,8092,5173 |
  Select-Object LocalAddress,LocalPort,OwningProcess
~~~

Ports 8000 (FastAPI), 8081 (Metro), 8090 (OCR), 8091 (YOLO), 8092 (STT), and
5173 (dashboard) may be occupied by a previous Walklin process or an
unrelated process. The service managers refuse unknown owners. Stop only with
the matching manager; never kill a PID merely because its port matches.

## Docker and workers

- Docker engine unavailable: start Docker Desktop, then run docker version.
- OCR reports missing libGL.so.1/GLib: use the maintained Docker OCR image;
  do not install random host libraries into the backend environment.
- OCR first start is slow: wait for PaddleX model download and inspect
  docker compose logs -f ocr.
- Torch CPU-wheel download is unexpectedly huge: use Windows YOLO hybrid mode;
  the CPU-only YOLO Docker image is not the supported path yet.
- Worker 401/403: compare the ignored base token and the container environment;
  never print either value.

## Dashboard and network

- Dashboard loads but API calls fail: inspect the Vite proxy target and
  confirm Windows FastAPI is listening on 8000.
- Samsung cannot reach FastAPI: use the printed LAN IP, keep phone and laptop
  on the same private Wi-Fi, and allow only private-network TCP 8000.
- Metro cannot connect: use the native Expo development client, not Expo Go;
  ensure port 8081 is reachable and the app's public API URL is the printed
  LAN URL.
- Signaling succeeds but video is frozen: inspect ICE/peer state, RTP stats,
  backend frame statistics, and Windows firewall/UDP behavior. REST health
  does not prove media flow.

## Database

- Wrong database: hybrid uses DB_NAME=walklin and host port 5433; test
  databases must be explicit and isolated.
- Password/volume mismatch: an existing PostgreSQL volume retains the role
  password from initialization. Editing .env.docker alone does not change it.
  Inspect container environment and database access before changing anything.
- Missing historical JPEG: Stage 8 preview reports missing paths; do not
  delete rows or run retention cleanup as a workaround.
- Fresh database: apply schema.sql and migrations 001--005 in order once.
  Existing databases require constraint/table inspection first.

## Gemini and local fallback

- Gemini model unavailable: check that the account exposes the configured
  image-capable model. gemini-3-flash-preview was verified during development,
  but availability can change.
- 503/504: classify as provider unavailable/timeout; inspect sanitized backend
  logs and retry later. Do not log keys, images, or prompts.
- Local fallback answer: confirm cloud_consent was explicitly true and that
  the backend process inherited WALKLIN_VLM_PROVIDER=gemini. Fallback is
  expected when consent is false or Gemini fails.
- No cloud upload: the request must include cloud_consent=true and an active
  owner session with a fresh sampled frame.

## Safe recovery

Use status first:

~~~powershell
.\scripts/start-hybrid.ps1 -Mode Status
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker ps
~~~

Then stop only owned application services:

~~~powershell
.\scripts/start-hybrid.ps1 -Mode Stop
~~~

Do not use docker compose down -v, docker system prune, database resets,
migration reapplication, or broad taskkill commands. If a port is owned by an
unknown process, leave it running and report the blocker.
