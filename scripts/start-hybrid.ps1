[CmdletBinding()]
param(
    [ValidateSet("Start", "Restart", "Stop", "Status")]
    [string]$Mode = "Start",
    [string]$LanIp,
    [ValidateSet("Docker", "Windows")]
    [string]$YoloRuntime = "Docker",
    [switch]$WithMetro,
    [switch]$WithLocalWeb,
    [string]$BackendPython,
    [ValidateRange(1, 65535)]
    [int]$BackendPort = 8000
)

$ErrorActionPreference = "Stop"
$script:RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$script:ComposeFile = Join-Path $script:RepoRoot "docker-compose.yml"
$script:DatabaseComposeFile = Join-Path $script:RepoRoot "multimedia\docker-compose.yml"
$script:DockerEnvFile = Join-Path $script:RepoRoot "docker\.env.docker"
$script:BackendRoot = Join-Path $script:RepoRoot "backend"
$script:AiRoot = Join-Path $script:RepoRoot "ai_engine"
$script:MobileRoot = Join-Path $script:RepoRoot "mobile"
$script:WebRoot = Join-Path $script:RepoRoot "web"
$script:StateRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Walklin" } else { Join-Path $env:TEMP "Walklin" }
$script:StatePath = Join-Path $script:StateRoot "hybrid-state.json"
$script:Services = @(
    [pscustomobject]@{ Name = "YOLO"; Port = 8091; Health = "http://127.0.0.1:8091/docs"; Work = $script:AiRoot; Python = (Join-Path $script:AiRoot ".venv_detection\Scripts\python.exe"); App = "detection_worker:app" },
    [pscustomobject]@{ Name = "Backend"; Port = $BackendPort; Health = "http://127.0.0.1:${BackendPort}/api/v1/health"; Work = $script:BackendRoot; Python = (Join-Path $script:BackendRoot ".venv312\Scripts\python.exe"); App = "app.main:app" },
    [pscustomobject]@{ Name = "Metro"; Port = 8081; Health = "http://127.0.0.1:8081"; Work = $script:MobileRoot; Python = $null; App = $null },
    [pscustomobject]@{ Name = "Web"; Port = 5173; Health = "http://127.0.0.1:5173/api/v1/health"; Work = $script:WebRoot; Python = $null; App = $null }
)

function Fail([string]$Message) { throw $Message }
function Require-File([string]$Path, [string]$Description) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Fail "$Description not found: $Path" }
}
function Require-BackendPostgresDriver([string]$Python) {
    # Fail before starting Uvicorn if the selected environment cannot use the
    # PostgreSQL adapter required by memory storage and automatic analysis.
    & $Python -c "import psycopg" *> $null
    if ($LASTEXITCODE -ne 0) {
        Fail "Backend Python is missing psycopg. Install the declared dependencies with: `"$Python`" -m pip install -r `"$(Join-Path $script:BackendRoot 'requirements.txt')`""
    }
}
function Ensure-StateDirectory {
    if (-not (Test-Path -LiteralPath $script:StateRoot -PathType Container)) {
        New-Item -ItemType Directory -Path $script:StateRoot -Force | Out-Null
    }
}
function Read-State {
    if (-not (Test-Path -LiteralPath $script:StatePath -PathType Leaf)) { return $null }
    try {
        $state = Get-Content -LiteralPath $script:StatePath -Raw | ConvertFrom-Json
        if ($state.RepoRoot -eq $script:RepoRoot) { $state }
    }
    catch { Write-Warning "Ignoring unreadable hybrid state; stale processes will not be stopped automatically."; return $null }
}
function Write-State($Entries, [string]$LanAddress) {
    Ensure-StateDirectory
    $temporaryPath = "$($script:StatePath).$PID.tmp"
    try {
        [pscustomobject]@{ RepoRoot = $script:RepoRoot; CreatedUtc = [DateTime]::UtcNow.ToString("o"); LanIp = $LanAddress; Services = @($Entries) } |
            ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $temporaryPath -Encoding UTF8
        Move-Item -LiteralPath $temporaryPath -Destination $script:StatePath -Force
    } finally {
        if (Test-Path -LiteralPath $temporaryPath) { Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue }
    }
}
function Remove-State { if (Test-Path -LiteralPath $script:StatePath) { Remove-Item -LiteralPath $script:StatePath -Force } }
function Get-ListeningPids([int]$Port) {
    try { @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Select-Object -ExpandProperty OwningProcess -Unique) }
    catch { @(netstat -ano -p tcp | Select-String (":$Port\s+.*LISTENING\s+(\d+)$") | ForEach-Object { [int]$_.Matches[0].Groups[1].Value } | Select-Object -Unique) }
}
function Get-ProcessRecord([int]$ProcessId) {
    try { Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop }
    catch { return $null }
}
function Test-OwnedProcess([int]$ProcessId) {
    $record = Get-ProcessRecord $ProcessId
    if (-not $record) { return $false }
    $needle = $script:RepoRoot.TrimEnd('\')
    [string]$record.CommandLine -like "*$needle*"
}
function Test-StateProcess([int]$ProcessId) {
    $state = Read-State
    if (-not $state -or -not $state.Services) { return $false }
    $entry = @($state.Services | Where-Object { [int]$_.Pid -eq $ProcessId }) | Select-Object -First 1
    if (-not $entry) { return $false }
    Test-OwnedProcess $ProcessId
}
function Resolve-LanIp([string]$Requested) {
    if ($Requested) {
        $parsed = $null
        if (-not [Net.IPAddress]::TryParse($Requested, [ref]$parsed) -or $parsed.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or $parsed.IPAddressToString -eq "0.0.0.0") {
            Fail "LanIp must be a valid IPv4 address."
        }
        return $parsed.IPAddressToString
    }
    $virtualPattern = '(?i)(vmware|virtualbox|vbox|wsl|hyper-v|hyperv|docker|loopback|tailscale|zerotier|parallels|wireguard)'
    $records = @(
        Get-NetIPConfiguration -ErrorAction SilentlyContinue |
            Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address } |
            ForEach-Object {
                $alias = [string]$_.InterfaceAlias
                $score = if ($alias -match $virtualPattern) { 0 } elseif ($alias -match '(?i)(wi-?fi|wireless|ethernet)') { 2 } else { 1 }
                foreach ($address in @($_.IPv4Address | ForEach-Object { $_.IPAddress })) {
                    if ($address -and $address -notlike '127.*' -and $address -notlike '169.254.*') { [pscustomobject]@{ Address = [string]$address; Alias = $alias; Score = $score } }
                }
            } | Group-Object Address | ForEach-Object { $_.Group | Sort-Object Score -Descending | Select-Object -First 1 }
    )
    $physical = @($records | Where-Object { $_.Score -gt 0 })
    if ($physical.Count -eq 0) { Fail "No physical LAN IPv4 address found. Pass -LanIp explicitly." }
    $bestScore = ($physical | Measure-Object Score -Maximum).Maximum
    $best = @($physical | Where-Object { $_.Score -eq $bestScore })
    if ($best.Count -ne 1) { Fail "Multiple physical LAN IPv4 addresses found. Pass -LanIp explicitly." }
    $best[0].Address
}
function Import-LocalEnv([string]$Path) {
    Require-File $Path "Hybrid environment file"
    foreach ($line in Get-Content -LiteralPath $Path) {
        if ($line -match '^\s*([^#=][^=]*)=(.*)$') {
            $name = $matches[1].Trim(); $value = $matches[2].Trim()
            if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) { $value = $value.Substring(1, $value.Length - 2) }
            Set-Item -Path "Env:$name" -Value $value
        }
    }
}
function Validate-Configuration([string]$DetectionRuntime, [bool]$EnableMetro) {
    Import-LocalEnv $script:DockerEnvFile
    if ($env:DB_NAME -ne "walklin") { Fail "docker/.env.docker must set DB_NAME=walklin." }
    if (-not $env:DB_PASSWORD) { Fail "docker/.env.docker is missing DB_PASSWORD." }
    if (-not $env:WALKLIN_AI_ENGINE_TOKEN) { Fail "docker/.env.docker is missing WALKLIN_AI_ENGINE_TOKEN." }
    if ($env:WALKLIN_DETECTION_ENGINE_TOKEN -and $env:WALKLIN_DETECTION_ENGINE_TOKEN -ne $env:WALKLIN_AI_ENGINE_TOKEN) { Fail "WALKLIN_DETECTION_ENGINE_TOKEN must match WALKLIN_AI_ENGINE_TOKEN for hybrid mode." }
    if ($env:WALKLIN_STT_ENGINE_TOKEN -and $env:WALKLIN_STT_ENGINE_TOKEN -ne $env:WALKLIN_AI_ENGINE_TOKEN) { Fail "WALKLIN_STT_ENGINE_TOKEN must match WALKLIN_AI_ENGINE_TOKEN for hybrid mode." }
    $env:WALKLIN_DETECTION_ENGINE_TOKEN = $env:WALKLIN_AI_ENGINE_TOKEN
    $env:WALKLIN_STT_ENGINE_TOKEN = $env:WALKLIN_AI_ENGINE_TOKEN
    # Local trusted-LAN demo: native phones self-enroll with mobile-scoped tokens.
    # Explicit 0 in ignored docker/.env.docker disables this even in hybrid mode.
    if ([string]::IsNullOrWhiteSpace($env:WALKLIN_MOBILE_AUTO_ENROLL_ENABLED)) {
        $env:WALKLIN_MOBILE_AUTO_ENROLL_ENABLED = "1"
    }
    # LAN-only code-free dashboard requests still require explicit phone approval.
    if ([string]::IsNullOrWhiteSpace($env:WALKLIN_DASHBOARD_CODE_FREE_ENABLED)) {
        $env:WALKLIN_DASHBOARD_CODE_FREE_ENABLED = "1"
    }
    $env:WALKLIN_MULTIMEDIA_MODE = "real"
    if (-not $env:WALKLIN_MULTIMEDIA_EMBEDDINGS) { $env:WALKLIN_MULTIMEDIA_EMBEDDINGS = "0" }
    $env:DB_HOST = "127.0.0.1"; $env:DB_PORT = "5433"
    $env:WALKLIN_AI_ENGINE_URL = "http://127.0.0.1:8090/v1/ocr"
    $env:WALKLIN_DETECTION_ENGINE_URL = "http://127.0.0.1:8091/v1/detect"
    # CPU image processing: skip OpenCV OpenCL driver initialization on Windows.
    $env:OPENCV_OPENCL_RUNTIME = "disabled"
    $env:WALKLIN_STT_ENGINE_URL = "http://127.0.0.1:8092/v1/transcribe"
    $env:WALKLIN_BACKEND_PROXY_TARGET = "http://host.docker.internal:$BackendPort"
    $env:WALKLIN_DETECTION_MODEL_PATH = Join-Path $script:AiRoot "models\yolo26n.pt"
    Require-File $env:WALKLIN_DETECTION_MODEL_PATH "YOLO checkpoint"
    if ($DetectionRuntime -eq "Windows") {
        Require-File (Join-Path $script:AiRoot ".venv_detection\Scripts\python.exe") "Windows YOLO Python interpreter"
    }
    if ($EnableMetro) {
        Require-File (Join-Path $script:MobileRoot "package.json") "Mobile package manifest"
    }
}
function Invoke-Compose([string[]]$Arguments) {
    if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) { Fail "Docker is required for hybrid startup." }
    & docker compose -f $script:ComposeFile -f $script:DatabaseComposeFile --env-file $script:DockerEnvFile @Arguments
    if ($LASTEXITCODE -ne 0) { Fail "Docker Compose failed with exit code $LASTEXITCODE." }
}
function Test-DockerYoloRunning {
    if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) { return $false }
    if (-not (Test-Path -LiteralPath $script:DockerEnvFile -PathType Leaf)) { return $false }
    try {
        $ids = @(& docker.exe compose -f $script:ComposeFile -f $script:DatabaseComposeFile --env-file $script:DockerEnvFile ps -q --status running yolo 2>$null)
        return ($LASTEXITCODE -eq 0 -and @($ids | Where-Object { $_ }).Count -gt 0)
    } catch { return $false }
}
function Wait-Http([string]$Url, [int]$TimeoutSeconds = 30) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        try { $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3; if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) { return $true } } catch { }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    $false
}
function Start-Window([string]$Name, [string]$Work, [string]$Command) {
    # Keep the repo path in the PowerShell command line for ownership checks.
    # Without it, Metro's plain "npx expo start" command cannot be safely
    # recognized and cleaned up by Stop-TrackedServices.
    $escapedRepoRoot = $script:RepoRoot.Replace("'", "''")
    $fullCommand = "`$Host.UI.RawUI.WindowTitle = 'Walklin $Name - $escapedRepoRoot'; `$ErrorActionPreference = 'Continue'; $Command"
    $process = Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -WorkingDirectory $Work -ArgumentList @("-NoLogo", "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", $fullCommand) -PassThru
    if (-not $process) { Fail "Could not start $Name." }
    [pscustomobject]@{ Name = $Name; Pid = [int]$process.Id; StartedUtc = $process.StartTime.ToUniversalTime().ToString("o") }
}
function Stop-TrackedServices {
    $state = Read-State
    if ($state -and $state.Services) {
        foreach ($entry in @($state.Services)) {
            $trackedProcessId = [int]$entry.Pid
            if ((Get-Process -Id $trackedProcessId -ErrorAction SilentlyContinue) -and (Test-StateProcess $trackedProcessId)) {
                & taskkill.exe /PID $trackedProcessId /T /F 2>$null | Out-Null
            }
        }
    }
    Remove-State
    if (Get-Command docker.exe -ErrorAction SilentlyContinue) {
        try { Invoke-Compose @("stop", "ocr", "stt", "yolo", "web") } catch { Write-Warning $_.Exception.Message }
    }
}
function Show-Status([string]$LanAddress) {
    Write-Host "WALKLIN HYBRID STATUS"
    if (Get-Command docker.exe -ErrorAction SilentlyContinue) {
        try { Invoke-Compose @("ps", "postgres", "ocr", "stt", "yolo", "web") } catch { Write-Warning $_.Exception.Message }
    }
    $dockerYolo = Test-DockerYoloRunning
    $yoloListeners = @(Get-ListeningPids 8091)
    if ($dockerYolo) {
        $yoloStatus = if (Wait-Http "http://127.0.0.1:8091/health" 2) { "READY (Docker CPU)" } else { "STARTING/UNHEALTHY (Docker)" }
    } elseif ($yoloListeners.Count -eq 0) {
        $yoloStatus = "STOPPED"
    } elseif (@($yoloListeners | Where-Object { Test-OwnedProcess $_ }).Count -eq $yoloListeners.Count) {
        $yoloStatus = "READY (Windows process)"
    } else {
        $yoloStatus = "BLOCKED/UNKNOWN"
    }
    Write-Host ("{0,-8} {1,-7} {2}" -f "YOLO", 8091, $yoloStatus)
    foreach ($service in $script:Services) {
        if ($service.Name -eq "YOLO" -or ($service.Name -eq "Web" -and -not $WithLocalWeb -and -not ($trackedEntries | Where-Object Name -eq "Web"))) { continue }
        $pids = @(Get-ListeningPids $service.Port)
        $state = if ($pids.Count -eq 0) { "STOPPED" } elseif (@($pids | Where-Object { Test-OwnedProcess $_ }).Count -eq $pids.Count) { "READY (transport)" } else { "BLOCKED/UNKNOWN" }
        if ($state -eq "READY (transport)" -and $service.Name -in @("Backend", "Web")) {
            $state = if (Wait-Http $service.Health 2) { "READY (HTTP)" } else { "STARTING/UNHEALTHY" }
        }
        $pidText = if ($pids.Count -gt 0) { " [PID $($pids -join ',')]" } else { "" }
        Write-Host ("{0,-8} {1,-7} {2}{3}" -f $service.Name, $service.Port, $state, $pidText)
    }
    if ($LanAddress) { Write-Host "Samsung API: http://${LanAddress}:${BackendPort}/api/v1" }
}

$mutex = New-Object Threading.Mutex($false, "Local\WalklinHybridManager")
if (-not $mutex.WaitOne(0)) { Fail "Another hybrid service-manager invocation is already running." }
$started = @()
$trackedEntries = @()
$stateUpdated = $false
try {
    $previousState = Read-State
    $trackedEntries = @($previousState.Services | Where-Object { $_ -and (Test-StateProcess ([int]$_.Pid)) })
    $trackedBackend = $trackedEntries | Where-Object Name -eq "Backend" | Select-Object -First 1
    $backendService = $script:Services | Where-Object Name -eq "Backend"
    if ($trackedBackend -and $Mode -in @("Stop", "Status") -and -not $PSBoundParameters.ContainsKey("BackendPort")) {
        $BackendPort = [int]$trackedBackend.Port
        $backendService.Port = $BackendPort
        $backendService.Health = "http://127.0.0.1:${BackendPort}/api/v1/health"
    }
    $statusLanIp = if ($LanIp) { Resolve-LanIp $LanIp } else { $previousState.LanIp }
    if ($Mode -eq "Status") { Show-Status $statusLanIp; exit 0 }
    if ($BackendPort -in @(5433, 5173, 8081, 8090, 8091, 8092)) { Fail "Backend port $BackendPort is reserved for another hybrid service." }
    if ($trackedBackend -and $trackedBackend.Port -ne $BackendPort -and $Mode -ne "Restart") {
        Fail "Walklin is tracked on port $($trackedBackend.Port). Use that port to stop it, or use Restart to switch ports."
    }
    if ($Mode -eq "Stop") { Stop-TrackedServices; Show-Status; exit 0 }
    if (@(Get-ListeningPids $BackendPort | Where-Object { -not (Test-OwnedProcess $_) }).Count -gt 0) {
        Fail "Backend port $BackendPort is occupied by an unknown process. No hybrid services were started."
    }
    Validate-Configuration $YoloRuntime $WithMetro.IsPresent
    if ($BackendPython) {
        Require-File $BackendPython "Backend Python interpreter"
        $backendService.Python = (Resolve-Path -LiteralPath $BackendPython).Path
    }
    Require-File $backendService.Python "Backend Python interpreter"
    Require-BackendPostgresDriver $backendService.Python
    if ($WithLocalWeb) {
        Require-File (Join-Path $script:WebRoot "node_modules\.bin\vite.cmd") "Local Vite executable"
    }
    $lanAddress = Resolve-LanIp $LanIp
    if ($Mode -eq "Restart") { Stop-TrackedServices; $trackedEntries = @() }
    elseif ($WithLocalWeb) { Invoke-Compose @("stop", "web") }
    $dockerYolo = Test-DockerYoloRunning
    $yoloListeners = @(Get-ListeningPids 8091)
    if ($YoloRuntime -eq "Docker") {
        if ($yoloListeners.Count -gt 0 -and -not $dockerYolo) {
            Fail "Port 8091 is already owned by a Windows or unknown YOLO worker. Use -Mode Restart -YoloRuntime Docker to switch runtimes safely."
        }
    } elseif ($dockerYolo) {
        Fail "Docker YOLO is running. Use -Mode Restart -YoloRuntime Windows to switch runtimes safely."
    }
    # Only start Expo Metro for a development client. Installed standalone APKs
    # contain their JavaScript bundle and do not need Metro.
    $runtimeServices = @($script:Services | Where-Object {
        ($_.Name -ne "YOLO" -or $YoloRuntime -eq "Windows") -and
        ($_.Name -ne "Metro" -or $WithMetro.IsPresent) -and
        ($_.Name -ne "Web" -or $WithLocalWeb.IsPresent)
    })
    foreach ($service in $runtimeServices) {
        $existing = @(Get-ListeningPids $service.Port)
        $unknown = @($existing | Where-Object { -not (Test-OwnedProcess $_) })
        if ($unknown.Count -gt 0) { Fail "$($service.Name) port $($service.Port) is occupied by an unknown process. No hybrid services were started." }
    }
    $composeServices = @("postgres", "ocr", "stt")
    if ($YoloRuntime -eq "Docker") {
        Write-Host "Starting Dockerized CPU YOLO on localhost:8091. On the first run, build it with:"
        Write-Host "  docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker build yolo"
        $composeServices += "yolo"
    } else {
        Write-Host "Using Windows YOLO worker (fallback mode)."
    }
    if (-not $WithLocalWeb) { $composeServices += "web" }
    Invoke-Compose (@("up", "-d", "--no-build") + $composeServices)
    if (-not (Wait-Http "http://127.0.0.1:8090/docs" 45)) { Fail "Docker PaddleOCR did not become ready." }
    if (-not (Wait-Http "http://127.0.0.1:8092/ready" 210)) { Fail "Docker Speech did not complete Base/Small inference warm-up. Check: docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker logs --tail=120 stt" }
    if ($YoloRuntime -eq "Docker" -and -not (Wait-Http "http://127.0.0.1:8091/health" 150)) {
        Fail "Docker YOLO did not load its checkpoint. Check: docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker logs --tail=80 yolo"
    }
    foreach ($service in $runtimeServices) {
        $existing = @(Get-ListeningPids $service.Port)
        if ($existing.Count -gt 0) {
            if (@($existing | Where-Object { -not (Test-OwnedProcess $_) }).Count -gt 0) { Fail "$($service.Name) port $($service.Port) is occupied by an unknown process." }
            Write-Host "$($service.Name) is already running; reusing the owned listener."
            continue
        }
        if ($service.Name -eq "YOLO") {
            $command = "& '$($service.Python)' -m uvicorn '$($service.App)' --app-dir '$($service.Work)' --host 127.0.0.1 --port $($service.Port)"
            $entry = Start-Window $service.Name $service.Work $command
        } elseif ($service.Name -eq "Backend") {
            $pythonPath = $service.Python.Replace("'", "''")
            $command = "& '$pythonPath' -m uvicorn '$($service.App)' --app-dir '$($service.Work)' --host 0.0.0.0 --port $($service.Port)"
            $entry = Start-Window $service.Name $service.Work $command
        } elseif ($service.Name -eq "Web") {
            $command = "Remove-Item Env:WALKLIN_AI_ENGINE_TOKEN,Env:WALKLIN_DETECTION_ENGINE_TOKEN,Env:WALKLIN_STT_ENGINE_TOKEN,Env:DB_PASSWORD,Env:GEMINI_API_KEY -ErrorAction SilentlyContinue; `$env:WALKLIN_BACKEND_PROXY_TARGET = 'http://127.0.0.1:$BackendPort'; & npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort"
            $entry = Start-Window $service.Name $service.Work $command
        } else {
            $env:EXPO_PUBLIC_API_BASE_URL = "http://${lanAddress}:${BackendPort}/api/v1"
            $command = "Remove-Item Env:WALKLIN_AI_ENGINE_TOKEN,Env:WALKLIN_DETECTION_ENGINE_TOKEN,Env:WALKLIN_STT_ENGINE_TOKEN,Env:DB_PASSWORD,Env:GEMINI_API_KEY -ErrorAction SilentlyContinue; & npx.cmd expo start --dev-client --port 8081"
            $entry = Start-Window $service.Name $service.Work $command
        }
        $entry | Add-Member -NotePropertyName Port -NotePropertyValue $service.Port
        $started += $entry
        Write-State ($trackedEntries + $started) $lanAddress
        $stateUpdated = $true
    }
    if ($YoloRuntime -eq "Windows" -and -not (Wait-Http "http://127.0.0.1:8091/health" 75)) {
        Fail "Windows YOLO did not load its checkpoint."
    }
    if (-not (Wait-Http $backendService.Health 45)) { Fail "Windows FastAPI did not become ready." }
    if ($WithLocalWeb) {
        if (-not (Wait-Http "http://127.0.0.1:5173/api/v1/health" 30)) { Fail "Local dashboard proxy did not become ready." }
        Write-Host "Local dashboard: http://127.0.0.1:5173"
    }
    Show-Status $lanAddress
    Write-Host "Hybrid services ready."
    if ($WithMetro.IsPresent) {
        Write-Host "Expo Metro is running for the native development client on port 8081."
    } else {
        Write-Host "Expo Metro not started (standalone APK mode). Use -WithMetro for the Expo development client."
    }
} catch {
    $failureMessage = $_.Exception.Message
    if ($started.Count -gt 0) {
        foreach ($entry in $started) {
            $trackedProcessId = [int]$entry.Pid
            if ((Get-Process -Id $trackedProcessId -ErrorAction SilentlyContinue) -and (Test-OwnedProcess $trackedProcessId)) {
                try { & taskkill.exe /PID $trackedProcessId /T /F 2>$null | Out-Null }
                catch { Write-Warning ("Could not stop tracked process {0}: {1}" -f $trackedProcessId, $_.Exception.Message) }
            }
        }
    }
    if ($stateUpdated) {
        if ($trackedEntries.Count -gt 0) { Write-State $trackedEntries $previousState.LanIp }
        else { Remove-State }
    }
    Write-Error ("Hybrid startup failed: {0}" -f $failureMessage) -ErrorAction Continue
    exit 1
} finally { $mutex.ReleaseMutex(); $mutex.Dispose() }
