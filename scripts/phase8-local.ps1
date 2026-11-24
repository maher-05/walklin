[CmdletBinding()]
param(
    [ValidateSet('Check','Start','Metro','Phone')][string]$Mode = 'Check',
    [string]$BackendRoot,
    [string]$BackendPython,
    [string]$OcrPython,
    [string]$YoloPython,
    [string]$SpeechPython,
    [string]$Adb,
    [string]$Serial
)

$ErrorActionPreference = 'Stop'
$mobile = Join-Path (Split-Path $PSScriptRoot -Parent) 'mobile'
$api = 'http://127.0.0.1:8000/api/v1'
$metro = 'http://127.0.0.1:8084'

function Invoke-Adb {
    & $script:Adb @args
    if ($LASTEXITCODE -ne 0) { throw 'ADB command failed. Check USB debugging and device authorization.' }
}

if ($Mode -eq 'Phone') {
    if (-not $Adb) {
        $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT }
               else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
        $candidate = Join-Path $sdk 'platform-tools\adb.exe'
        $Adb = if (Test-Path -LiteralPath $candidate) { $candidate } else { (Get-Command adb.exe).Source }
    }
    $devices = @(Invoke-Adb devices | ForEach-Object { if ($_ -match '^(\S+)\s+device\s*$') { $Matches[1] } })
    if (-not $Serial -and $devices.Count -eq 1) { $Serial = $devices[0] }
    if (-not $Serial -or $devices -notcontains $Serial) {
        throw 'Connect and authorize a USB debugging device. Pass -Serial if several devices are connected.'
    }
    Invoke-Adb -s $Serial reverse tcp:8000 tcp:8000
    Invoke-Adb -s $Serial reverse tcp:8084 tcp:8084
    $url = [uri]::EscapeDataString($metro)
    Invoke-Adb -s $Serial shell am start -a android.intent.action.VIEW -d "walklin://expo-development-client/?url=$url" com.walklin.mobile
    return
}

function Test-Http([string]$Url, [string]$Expected) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2
        $content = $response.Content
        if ($content -is [byte[]]) { $content = [Text.Encoding]::UTF8.GetString($content) }
        return $response.StatusCode -eq 200 -and $content -match $Expected
    } catch { return $false }
}

function Test-Port([int]$Port) {
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    return $listeners.Port -contains $Port
}

if ($Mode -eq 'Metro') {
    if (Test-Port 8084) { throw "Port 8084 is occupied. Verify that the running Metro is from $mobile." }
    $expo = Join-Path $mobile 'node_modules\.bin\expo.cmd'
    if (-not (Test-Path -LiteralPath $expo)) { throw "Expo dependencies are unavailable under $mobile." }
    $env:EXPO_PUBLIC_API_BASE_URL = $api
    Push-Location $mobile
    try {
        & $expo start --dev-client --localhost --port 8084
        if ($LASTEXITCODE -ne 0) { throw 'Metro failed to start.' }
    } finally { Pop-Location }
    return
}

if (-not $BackendRoot) { $BackendRoot = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'walklin' }
$backend = Join-Path $BackendRoot 'backend'
$ai = Join-Path $BackendRoot 'ai_engine'
if (-not $BackendPython) { $BackendPython = Join-Path $backend '.venv312\Scripts\python.exe' }
if (-not $OcrPython) { $OcrPython = $BackendPython }
if (-not $YoloPython) { $YoloPython = Join-Path $backend '.venv\Scripts\python.exe' }
if (-not $SpeechPython) { $SpeechPython = Join-Path $ai '.venv_stt\Scripts\python.exe' }
$services = @(
    @{ Name = 'PaddleOCR'; Port = 8090; Path = '/v1/ocr'; Folder = $ai; Python = $OcrPython; App = 'app:app'; Import = 'import torch, paddle, paddleocr, uvicorn' }
    @{ Name = 'YOLO'; Port = 8091; Path = '/v1/detect'; Folder = $ai; Python = $YoloPython; App = 'detection_worker:app'; Import = 'import ultralytics, uvicorn' }
    @{ Name = 'Whisper'; Port = 8092; Path = '/v1/transcribe'; Folder = $ai; Python = $SpeechPython; App = 'stt_worker:app'; Import = 'import faster_whisper, uvicorn' }
    @{ Name = 'Backend'; Port = 8000; Folder = $backend; Python = $BackendPython; App = 'app.main:app'; Import = 'import fastapi, uvicorn' }
)
$missing = @()
$blocked = $false
foreach ($service in $services) {
    $healthy = if ($service.Path) { Test-Http "http://127.0.0.1:$($service.Port)/openapi.json" ('"' + $service.Path + '"') }
               else { Test-Http "$api/health" '"status"\s*:\s*"ok"' }
    $status = if ($healthy) { 'HTTP ready' }
        elseif (Test-Port $service.Port) { $blocked = $true; 'Occupied or still starting' }
        else { $missing += $service; 'Stopped' }
    Write-Host ("{0,-10} {1}  {2}" -f $service.Name, $service.Port, $status)
}
$metroStatus = if (Test-Http "$metro/status" 'packager-status:running') { 'HTTP ready' }
    elseif (Test-Port 8084) { 'Occupied or still starting' } else { 'Stopped' }
Write-Host "Metro      8084  $metroStatus"
if ($Mode -eq 'Check') { return }
if ($blocked) { throw 'An expected port is occupied. Check again after any workers have finished starting.' }
if (-not $missing.Count) { return }

if (-not $env:WALKLIN_AI_ENGINE_TOKEN) {
    if ($missing.Count -ne $services.Count) {
        throw 'Set WALKLIN_AI_ENGINE_TOKEN to the existing stack token before starting missing services.'
    }
    $secret = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($secret) } finally { $rng.Dispose() }
    $env:WALKLIN_AI_ENGINE_TOKEN = [Convert]::ToBase64String($secret)
}
$env:WALKLIN_DETECTION_ENGINE_TOKEN = $env:WALKLIN_AI_ENGINE_TOKEN
$env:WALKLIN_STT_ENGINE_TOKEN = $env:WALKLIN_AI_ENGINE_TOKEN
$env:WALKLIN_AI_ENGINE_URL = 'http://127.0.0.1:8090/v1/ocr'
$env:WALKLIN_DETECTION_ENGINE_URL = 'http://127.0.0.1:8091/v1/detect'
$env:WALKLIN_STT_ENGINE_URL = 'http://127.0.0.1:8092/v1/transcribe'
$env:WALKLIN_VLM_PROVIDER = 'local'
$env:HF_HUB_OFFLINE = '1'
$env:PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK = 'True'
$env:PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT = 'False'

if ($missing.Name -contains 'PaddleOCR') {
    $cache = if ($env:PADDLE_PDX_CACHE_HOME) { $env:PADDLE_PDX_CACHE_HOME } else { Join-Path $env:USERPROFILE '.paddlex' }
    foreach ($model in 'PP-OCRv5_mobile_det', 'latin_PP-OCRv5_mobile_rec') {
        $config = Join-Path $cache "official_models\$model\inference.yml"
        if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { throw "Cached PaddleOCR model is unavailable at $config." }
    }
}
if ($missing.Name -contains 'YOLO') {
    if (-not $env:WALKLIN_DETECTION_MODEL_PATH) { $env:WALKLIN_DETECTION_MODEL_PATH = Join-Path $ai 'models\yolo26n.pt' }
    if (-not (Test-Path -LiteralPath $env:WALKLIN_DETECTION_MODEL_PATH -PathType Leaf)) { throw 'The configured YOLO checkpoint is unavailable.' }
}
foreach ($service in $missing) {
    if (-not (Test-Path -LiteralPath $service.Folder -PathType Container)) { throw "Service directory unavailable for $($service.Name): $($service.Folder)" }
    $python = Get-Item -LiteralPath $service.Python -ErrorAction SilentlyContinue
    if (-not $python -or $python.Length -eq 0) { throw "Python interpreter missing or empty for $($service.Name): $($service.Python)" }
    $service.Python = $python.FullName
    $check = $service.Import
    if ($service.Name -eq 'Whisper') {
        $check += "; import os; from pathlib import Path; from faster_whisper.utils import download_model; model = os.getenv('WALKLIN_WHISPER_MODEL', 'base'); cache = Path(model) if Path(model).is_dir() else Path(download_model(model, local_files_only=True)); assert (cache / 'model.bin').is_file()"
    }
    & $service.Python -c $check *> $null
    if ($LASTEXITCODE -ne 0) { throw "Dependency or cached model check failed for $($service.Name). Check interpreter $($service.Python)." }
}

$logRoot = Join-Path $env:LOCALAPPDATA ("Walklin\phase8-" + [guid]::NewGuid().ToString('N'))
New-Item -Path $logRoot -ItemType Directory | Out-Null
foreach ($service in $missing) {
    $arguments = @('-m', 'uvicorn', $service.App, '--host', '127.0.0.1', '--port', $service.Port)
    if ($service.Name -eq 'PaddleOCR') {
        $arguments = @('-c', '"import torch; import uvicorn; uvicorn.run(''app:app'', host=''127.0.0.1'', port=8090)"')
    }
    $logs = @{
        RedirectStandardOutput = Join-Path $logRoot "$($service.Name).out.log"
        RedirectStandardError = Join-Path $logRoot "$($service.Name).err.log"
    }
    Start-Process -FilePath $service.Python -WorkingDirectory $service.Folder -ArgumentList $arguments -WindowStyle Hidden @logs
    Write-Host "$($service.Name) starting on $($service.Port)."
}
Write-Host "Run Check to verify HTTP readiness. Local logs are in $logRoot."
