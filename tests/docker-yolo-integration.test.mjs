import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('YOLO Compose service is localhost-only with a read-only checkpoint and actual model health', () => {
  const compose = source('docker-compose.yml');
  const yolo = compose.match(/  yolo:\n([\s\S]*?)\n  stt:/)?.[1];
  assert.ok(yolo, 'Docker Compose must declare YOLO');
  assert.match(yolo, /docker\/Dockerfile\.yolo/);
  assert.match(yolo, /127\.0\.0\.1:8091:8091/);
  assert.match(yolo, /\.\/ai_engine\/models:\/app\/ai_engine\/models:ro/);
  assert.match(yolo, /WALKLIN_DETECTION_ENGINE_TOKEN/);
  assert.match(yolo, /127\.0\.0\.1:8091\/health/);
});

test('Docker image installs CPU-only torch and preserves the standalone detection worker', () => {
  const dockerfile = source('docker/Dockerfile.yolo');
  assert.match(dockerfile, /python:3\.11-slim/);
  assert.match(dockerfile, /https:\/\/download\.pytorch\.org\/whl\/cpu/);
  assert.match(dockerfile, /torch==2\.5\.1\+cpu/);
  assert.match(dockerfile, /torchvision==0\.20\.1\+cpu/);
  assert.match(dockerfile, /COPY ai_engine\/detection_worker\.py/);
  assert.doesNotMatch(dockerfile, /COPY\s+ai_engine\/models/);
  const worker = source('ai_engine/detection_worker.py');
  assert.match(worker, /@app\.get\("\/health"\)/);
  assert.match(worker, /@app\.post\("\/v1\/detect"\)/);
  assert.match(worker, /device="cpu"/);
});

test('Hybrid launcher defaults to Docker YOLO, stops it, and supports explicit Windows fallback', () => {
  const script = source('scripts/start-hybrid.ps1');
  assert.match(script, /\[string\]\$YoloRuntime = "Docker"/);
  assert.match(script, /ValidateSet\("Docker", "Windows"\)/);
  assert.match(script, /Test-DockerYoloRunning/);
  assert.match(script, /Invoke-Compose @\("stop", "ocr", "stt", "yolo", "web"\)/);
  assert.match(script, /\$composeServices = @\("postgres", "ocr", "stt"\)/);
  assert.match(script, /\$composeServices \+= "yolo"/);
  assert.match(script, /Invoke-Compose \(@\("up", "-d", "--no-build"\) \+ \$composeServices\)/);
  assert.match(script, /\$YoloRuntime -eq "Windows"/);
  assert.match(script, /Wait-Http "http:\/\/127\.0\.0\.1:8091\/health"/);
  assert.doesNotMatch(script, /\$pid\s*=/i, 'PowerShell read-only PID must not be assigned');
});

test('Hybrid standalone mode leaves Metro off, but -WithMetro enables Expo development', () => {
  const script = source('scripts/start-hybrid.ps1');
  assert.match(script, /\[switch\]\$WithMetro/);
  assert.match(script, /\$WithMetro\.IsPresent/);
  assert.match(script, /\$_.Name -ne "Metro" -or \$WithMetro\.IsPresent/);
  assert.match(script, /Expo Metro not started \(standalone APK mode\)/);
  assert.match(script, /npx\.cmd expo start --dev-client --port 8081/);
  // Stopping the hybrid stack must also clean up Metro if it was started
  // under the optional development mode.
  assert.match(script, /\$escapedRepoRoot = \$script:RepoRoot\.Replace/);
  assert.match(script, /Walklin \$Name - \$escapedRepoRoot/);
  assert.match(script, /function Stop-TrackedServices/);
  assert.match(script, /taskkill\.exe \/PID \$trackedProcessId \/T \/F/);
});

test('Backend keeps the same authenticated YOLO request path after containerization', () => {
  const client = source('backend/app/ai_engine/client.py');
  const script = source('scripts/start-hybrid.ps1');
  assert.match(client, /127\.0\.0\.1:8091\/v1\/detect/);
  assert.match(client, /X-Walklin-Engine-Token/);
  assert.match(script, /127\.0\.0\.1:8091\/v1\/detect/);
});

test('Hybrid startup refuses to run the backend without its PostgreSQL runtime driver', () => {
  const script = source('scripts/start-hybrid.ps1');
  const requirements = source('backend/requirements.txt');
  assert.match(requirements, /psycopg\[binary\]>=3\.2,<4\.0/);
  assert.match(script, /function Require-BackendPostgresDriver/);
  assert.match(script, /-c "import psycopg"/);
  assert.match(script, /Require-BackendPostgresDriver \$backendService\.Python/);
  assert.match(script, /Install the declared dependencies/);
});

test('Hybrid can use the edited local dashboard on port 5173 without starting Docker web', () => {
  const script = source('scripts/start-hybrid.ps1');
  assert.match(script, /\[switch\]\$WithLocalWeb/);
  assert.match(script, /elseif \(\$WithLocalWeb\) \{ Invoke-Compose @\("stop", "web"\) \}/);
  assert.match(script, /if \(-not \$WithLocalWeb\) \{ \$composeServices \+= "web" \}/);
  assert.match(script, /\$_.Name -ne "Web" -or \$WithLocalWeb.IsPresent/);
  assert.match(script, /npm\.cmd run dev -- --host 127\.0\.0\.1 --port 5173 --strictPort/);
  assert.match(script, /Wait-Http "http:\/\/127\.0\.0\.1:5173\/api\/v1\/health"/);
  assert.match(script, /\$backendService\.Python = \(Resolve-Path -LiteralPath \$BackendPython\)\.Path/);
});
