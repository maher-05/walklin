[CmdletBinding()]
param(
    [ValidateSet("Start", "Restart", "Stop", "Status")]
    [string]$Mode = "Start",
    [switch]$Phone,
    [string]$LanIp
)

$ErrorActionPreference = "Stop"
$script:RepoRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$script:AiRoot = Join-Path $script:RepoRoot "ai_engine"
$script:BackendRoot = Join-Path $script:RepoRoot "backend"
$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { $env:TEMP }
$script:StateRoot = Join-Path $localAppData "Walklin"
$script:StatePath = Join-Path $script:StateRoot "service-state.json"
$script:FallbackStateRoot = Join-Path $script:RepoRoot ".walklin-state"
$script:PhoneMode = [bool]$Phone
$script:ServiceDefinitions = @(
    [pscustomobject]@{ Name = "Backend"; Port = 8000; Path = (Join-Path $script:BackendRoot ".venv\Scripts\python.exe"); Work = $script:BackendRoot; App = "app.main:app"; Health = "http://127.0.0.1:8000/api/v1/health" },
    [pscustomobject]@{ Name = "PaddleOCR"; Port = 8090; Path = (Join-Path $script:AiRoot ".venv\Scripts\python.exe"); Work = $script:AiRoot; App = "app:app"; Health = "http://127.0.0.1:8090/docs" },
    [pscustomobject]@{ Name = "YOLO"; Port = 8091; Path = $null; Work = $script:AiRoot; App = "detection_worker:app"; Health = "http://127.0.0.1:8091/docs" },
    [pscustomobject]@{ Name = "Speech"; Port = 8092; Path = (Join-Path $script:AiRoot ".venv_stt\Scripts\python.exe"); Work = $script:AiRoot; App = "stt_worker:app"; Health = "http://127.0.0.1:8092/docs" }
)
$script:MetroDefinition = [pscustomobject]@{ Name = "Metro"; Port = 8081; Path = "npx.cmd"; Work = (Join-Path $script:RepoRoot "mobile"); App = ""; Health = "http://127.0.0.1:8081" }

function Fail([string]$Message) { throw $Message }
function Require-File([string]$Path, [string]$Description) { if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Fail "$Description not found: $Path" } }
function Ensure-StateDirectory {
    if (Test-Path -LiteralPath $script:StateRoot -PathType Container) { return }
    try { New-Item -ItemType Directory -Path $script:StateRoot -Force -ErrorAction Stop | Out-Null }
    catch {
        Write-Warning "Cannot write per-user state at $script:StateRoot; using repository-local ignored fallback state."
        $script:StateRoot = $script:FallbackStateRoot
        $script:StatePath = Join-Path $script:StateRoot "service-state.json"
        New-Item -ItemType Directory -Path $script:StateRoot -Force | Out-Null
    }
}
function Read-State {
    if (-not (Test-Path -LiteralPath $script:StatePath -PathType Leaf)) { return $null }
    try { return (Get-Content -LiteralPath $script:StatePath -Raw | ConvertFrom-Json) } catch { Write-Warning "Ignoring unreadable service state: $script:StatePath"; return $null }
}
function Get-ActiveServiceDefinitions {
    $definitions = @($script:ServiceDefinitions)
    $state = Read-State
    $stateHasMetro = $false
    if ($state -and $state.Services) { $stateHasMetro = @($state.Services | Where-Object { $_.Name -eq "Metro" }).Count -gt 0 }
    if ($script:PhoneMode -or $stateHasMetro) { $definitions += $script:MetroDefinition }
    @($definitions)
}
function Write-State($Services) {
    Ensure-StateDirectory
    $serviceArray = @($Services | ForEach-Object { $_ })
    $temporaryPath = "$($script:StatePath).$PID.tmp"
    try {
        [pscustomobject]@{ RepoRoot = $script:RepoRoot; CreatedUtc = [DateTime]::UtcNow.ToString("o"); Services = $serviceArray } |
            ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $temporaryPath -Encoding UTF8
        Move-Item -LiteralPath $temporaryPath -Destination $script:StatePath -Force
    } finally {
        if (Test-Path -LiteralPath $temporaryPath) { Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue }
    }
}
function Remove-State { if (Test-Path -LiteralPath $script:StatePath) { Remove-Item -LiteralPath $script:StatePath -Force } }
function Get-ListeningPids([int]$Port) {
    try { @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction Stop | Select-Object -ExpandProperty OwningProcess -Unique) }
    catch { @(netstat -ano -p tcp | Select-String (":$Port\s+.*LISTENING\s+(\d+)$") | ForEach-Object { [int]($_.Matches[0].Groups[1].Value) } | Select-Object -Unique) }
}
function Get-ProcessRecord([int]$ProcessId) {
    try { return (Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop) }
    catch {
        try { $process = Get-Process -Id $ProcessId -ErrorAction Stop; return [pscustomobject]@{ ProcessId = $ProcessId; Name = $process.ProcessName; ExecutablePath = $process.Path; CommandLine = "<command line unavailable>"; StartTime = $process.StartTime } }
        catch { return $null }
    }
}
function Test-StateProcess([int]$ProcessId) {
    $state = Read-State
    if (-not $state -or -not $state.Services) { return $false }
    $entry = @($state.Services | Where-Object { [int]$_.Pid -eq $ProcessId }) | Select-Object -First 1
    if (-not $entry) { return $false }
    $record = Get-ProcessRecord $ProcessId
    if (-not $record -or -not $record.StartTime) { return $false }
    try { return ([DateTime]$record.StartTime.ToUniversalTime() - [DateTime]$entry.StartedUtc).Duration().TotalSeconds -lt 5 } catch { return $false }
}
function Get-Descendants([int]$RootPid) {
    $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
    $found = New-Object System.Collections.Generic.List[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    $queue.Enqueue($RootPid)
    while ($queue.Count -gt 0) {
        $parent = $queue.Dequeue()
        foreach ($item in ($all | Where-Object { $_.ParentProcessId -eq $parent })) {
            if (-not $found.Contains([int]$item.ProcessId)) { $found.Add([int]$item.ProcessId); $queue.Enqueue([int]$item.ProcessId) }
        }
    }
    @($found.ToArray())
}
function Stop-ProcessTree([int]$RootPid) {
    Stop-Process -Id $RootPid -ErrorAction SilentlyContinue
    & taskkill.exe /PID $RootPid /T /F 2>$null | Out-Null
}
function Test-RepoProcess([int]$ProcessId) {
    $record = Get-ProcessRecord $ProcessId
    if ($null -eq $record) { return $false }
    $needle = $script:RepoRoot.TrimEnd('\')
    return (($record.CommandLine -like "*$needle*") -or ($record.ExecutablePath -like "$needle\*"))
}
function Describe-Pids([int[]]$Pids) {
    foreach ($processId in $Pids) { $record = Get-ProcessRecord $processId; if ($record) { "PID ${processId}: $($record.Name) | $($record.CommandLine)" } else { "PID ${processId}: no longer exists" } }
}
function Get-PortReport {
    foreach ($definition in (Get-ActiveServiceDefinitions)) {
        $pids = @(Get-ListeningPids $definition.Port)
        $owners = @($pids | Where-Object { Test-RepoProcess $_ })
        [pscustomobject]@{ Definition = $definition; Pids = $pids; OwnedPids = $owners }
    }
}
function Assert-NoUnknownPorts {
    foreach ($report in (Get-PortReport)) {
        $unknown = @($report.Pids | Where-Object { $report.OwnedPids -notcontains $_ })
        if ($unknown.Count -gt 0) { Fail "$($report.Definition.Name) port $($report.Definition.Port) is blocked by an unknown process:`n$((Describe-Pids $unknown) -join "`n")`nRefusing to stop or replace it." }
    }
}
function Stop-OwnedServices {
    $state = Read-State
    $rootPids = @()
    if ($state -and $state.Services) { $rootPids += @($state.Services | ForEach-Object { [int]$_.Pid }) }
    foreach ($report in (Get-PortReport)) { $rootPids += @($report.OwnedPids) }
    $rootPids = @($rootPids | Select-Object -Unique)
    foreach ($rootPid in $rootPids) {
        $rootIsManaged = (Test-RepoProcess $rootPid) -or (Test-StateProcess $rootPid)
        if (-not $rootIsManaged) { continue }
        $targets = @((Get-Descendants $rootPid) + $rootPid) | Select-Object -Unique
        foreach ($target in ($targets | Sort-Object -Descending)) { Stop-Process -Id $target -ErrorAction SilentlyContinue }
        Stop-ProcessTree $rootPid
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do { $busy = @(Get-PortReport | Where-Object { $_.OwnedPids.Count -gt 0 }); if ($busy.Count -eq 0) { Remove-State; return $true }; Start-Sleep -Milliseconds 250 } while ([DateTime]::UtcNow -lt $deadline)
    Write-Warning "Owned Walklin processes did not release every port within 15 seconds."; return $false
}
function New-SharedToken {
    $bytes = New-Object byte[] 32; $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    [Convert]::ToBase64String($bytes)
}
function Open-ServiceWindow($Definition, [string]$Python, [string]$HostAddress = "127.0.0.1") {
    Require-File $Python "$($Definition.Name) Python interpreter"
    $command = "`$Host.UI.RawUI.WindowTitle = '$($Definition.Name)'; & '$Python' -m uvicorn '$($Definition.App)' --app-dir '$($Definition.Work)' --host $HostAddress --port $($Definition.Port)"
    $process = Start-Process -FilePath "powershell.exe" -WorkingDirectory $Definition.Work -ArgumentList @("-NoLogo", "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", $command) -PassThru
    if ($null -eq $process) { Fail "Could not obtain the process handle for $($Definition.Name)." }
    return $process
}
function Open-MetroWindow($Definition, [string]$ApiBaseUrl) {
    if (-not (Get-Command npx.cmd -ErrorAction SilentlyContinue)) { Fail "Expo Metro requires npx.cmd, but it was not found on PATH." }
    Require-File (Join-Path $Definition.Work "package.json") "Mobile package manifest"
    $command = "`$Host.UI.RawUI.WindowTitle = 'Metro'; `$env:EXPO_PUBLIC_API_BASE_URL = '$ApiBaseUrl'; & npx.cmd expo start --dev-client --port $($Definition.Port)"
    $process = Start-Process -FilePath "powershell.exe" -WorkingDirectory $Definition.Work -ArgumentList @("-NoLogo", "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", $command) -PassThru
    if ($null -eq $process) { Fail "Could not obtain the process handle for Metro." }
    return $process
}
function Resolve-PhoneLanIp([string]$Requested) {
    if ($Requested) {
        $parsed = $null
        if (-not [System.Net.IPAddress]::TryParse($Requested, [ref]$parsed) -or $parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or $parsed.IPAddressToString -eq "0.0.0.0") {
            Fail "LanIp must be a valid non-zero IPv4 address, for example 192.168.1.25."
        }
        return $parsed.IPAddressToString
    }
    $virtualPattern = '(?i)(vmware|virtualbox|vbox|wsl|hyper-v|hyperv|docker|loopback|tailscale|zerotier|parallels|wireguard)'
    $records = @(
        Get-NetIPConfiguration -ErrorAction SilentlyContinue |
            Where-Object { $_.IPv4DefaultGateway -and $_.IPv4Address } |
            ForEach-Object {
                $alias = [string]$_.InterfaceAlias
                $addresses = @($_.IPv4Address | ForEach-Object { $_.IPAddress })
                $isVirtual = $alias -match $virtualPattern
                $isPreferred = $alias -match '(?i)(wi-?fi|wireless|ethernet)'
                foreach ($address in $addresses) {
                    if ($address -and $address -notlike '127.*' -and $address -notlike '169.254.*') {
                        [pscustomobject]@{
                            Address = [string]$address
                            Alias = $alias
                            Score = if ($isVirtual) { 0 } elseif ($isPreferred) { 2 } else { 1 }
                        }
                    }
                }
            } |
            Group-Object Address |
            ForEach-Object {
                $best = $_.Group | Sort-Object Score -Descending | Select-Object -First 1
                $best
            }
    )
    if ($records.Count -eq 0) { Fail "Phone mode could not find an active physical LAN IPv4 address. Pass -LanIp <address> explicitly." }
    $physical = @($records | Where-Object { $_.Score -gt 0 })
    if ($physical.Count -eq 0) { Fail "Phone mode found only virtual or tunneled adapters ($($records.Alias -join ', ')). Pass -LanIp <address> explicitly." }
    $bestScore = ($physical | Measure-Object Score -Maximum).Maximum
    $best = @($physical | Where-Object { $_.Score -eq $bestScore })
    if ($best.Count -gt 1) {
        Fail "Phone mode found multiple active physical LAN IPv4 addresses: $(($best | ForEach-Object { "$($_.Address) [$($_.Alias)]" }) -join ', '). Pass -LanIp <address> explicitly."
    }
    $best[0].Address
}
function Resolve-YoloPython {
    $preferred = Join-Path $script:AiRoot ".venv_detection\Scripts\python.exe"
    if ((Test-Path -LiteralPath $preferred -PathType Leaf)) { & $preferred -c "import fastapi, ultralytics" 2>$null; if ($LASTEXITCODE -eq 0) { return $preferred } }
    $fallback = Join-Path $script:BackendRoot ".venv\Scripts\python.exe"
    $benchSite = Join-Path (Split-Path $script:RepoRoot -Parent) "walklin-bench\.venv\Lib\site-packages"
    if ((Test-Path -LiteralPath $fallback -PathType Leaf) -and (Test-Path -LiteralPath $benchSite -PathType Container)) { $old = $env:PYTHONPATH; $env:PYTHONPATH = $benchSite; & $fallback -c "import fastapi, ultralytics" 2>$null; $env:PYTHONPATH = $old; if ($LASTEXITCODE -eq 0) { Write-Warning "Using benchmark-environment fallback for YOLO."; return $fallback } }
    return $null
}
function Wait-Ready($Definition, [int]$ProcessId) {
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { return "FAILED" }
        if ((Get-ListeningPids $Definition.Port).Count -gt 0) { try { $response = Invoke-WebRequest -Uri $Definition.Health -UseBasicParsing -TimeoutSec 3; if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) { return "READY" } } catch { } }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    if ((Get-ListeningPids $Definition.Port).Count -eq 0) { return "FAILED" }
    "STARTING"
}
function Show-Status {
    Write-Host "WALKLIN SERVICE STATUS"
    foreach ($report in (Get-PortReport)) {
        $state = if ($report.Pids.Count -eq 0) { "STOPPED" } elseif ($report.OwnedPids.Count -eq $report.Pids.Count) { "READY (transport)" } else { "BLOCKED by unknown process" }
        Write-Host ("{0,-12} {1,-7} {2}" -f $report.Definition.Name, $report.Definition.Port, $state)
        if ($report.Pids.Count -gt 0 -and $report.OwnedPids.Count -lt $report.Pids.Count) { Describe-Pids (@($report.Pids | Where-Object { $report.OwnedPids -notcontains $_ })) | ForEach-Object { Write-Host "  $_" } }
    }
    $provider = if ($env:WALKLIN_VLM_PROVIDER) { $env:WALKLIN_VLM_PROVIDER } else { "gemini" }; $model = if ($env:WALKLIN_GEMINI_MODEL) { $env:WALKLIN_GEMINI_MODEL } else { "<not configured>" }
    Write-Host "Vision provider: $provider"; Write-Host "Vision model: $model"
    if ($script:PhoneMode) { Write-Host "Phone mode: enabled" }
}

$mutex = New-Object Threading.Mutex($false, "Local\WalklinServiceManager")
if (-not $mutex.WaitOne(0)) { Fail "Another Walklin service-manager invocation is already running." }
$started = @()
$stateWritten = $false
try {
    $existingState = Read-State
    if (-not $Phone -and $existingState -and $existingState.Services -and $Mode -in @("Stop", "Restart", "Status")) {
        if (@($existingState.Services | Where-Object { $_.Name -eq "Metro" }).Count -gt 0) { $script:PhoneMode = $true; $Phone = $true }
    }
    if ($Mode -eq "Status") { Show-Status; exit 0 }
    if ($Mode -eq "Stop") { Assert-NoUnknownPorts; if (Stop-OwnedServices) { Show-Status }; exit 0 }
    if ($Mode -eq "Restart") { Assert-NoUnknownPorts; if (-not (Stop-OwnedServices)) { Fail "Restart aborted because owned services did not stop cleanly." } }
    if ($Mode -eq "Start") {
        $reports = @(Get-PortReport); $occupied = @($reports | Where-Object { $_.Pids.Count -gt 0 })
        if (@($occupied | Where-Object { $_.OwnedPids.Count -lt $_.Pids.Count }).Count -gt 0) { Assert-NoUnknownPorts }
        if ($occupied.Count -gt 0) { Write-Warning "Walklin ports are already occupied by this checkout; use -Mode Restart to rotate the internal token safely."; Show-Status; exit 0 }
    }
    $phoneLanIp = $null
    if ($Phone) {
        $phoneLanIp = Resolve-PhoneLanIp $LanIp
        Write-Host "Phone mode LAN address: $phoneLanIp"
        Write-Host "Samsung backend URL: http://${phoneLanIp}:8000/api/v1"
        Write-Host "Expo Metro: open the existing native development build and use the Metro dev-client link on port 8081."
    }
    if ($Phone -and -not (Get-Command npx.cmd -ErrorAction SilentlyContinue)) { Fail "Phone mode requires npx.cmd for Expo Metro, but it was not found on PATH." }
    $token = New-SharedToken; $env:WALKLIN_AI_ENGINE_TOKEN = $token; $env:WALKLIN_DETECTION_ENGINE_TOKEN = $token; $env:WALKLIN_STT_ENGINE_TOKEN = $token; $env:PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT = "False"
    if (-not $env:WALKLIN_VLM_PROVIDER) { $env:WALKLIN_VLM_PROVIDER = "gemini" }
    $env:WALKLIN_AI_ENGINE_URL = "http://127.0.0.1:8090/v1/ocr"; $env:WALKLIN_DETECTION_ENGINE_URL = "http://127.0.0.1:8091/v1/detect"; $env:WALKLIN_STT_ENGINE_URL = "http://127.0.0.1:8092/v1/transcribe"
    if (-not $env:GEMINI_API_KEY -and $env:WALKLIN_VLM_PROVIDER -eq "gemini") { $secureKey = Read-Host "Optional Gemini API key (Enter to keep Gemini unavailable)" -AsSecureString; $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey); try { $env:GEMINI_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) } }
    if (-not $env:WALKLIN_GEMINI_MODEL -and $env:WALKLIN_VLM_PROVIDER -eq "gemini") { $env:WALKLIN_GEMINI_MODEL = Read-Host "Gemini image-capable model (Enter to keep Gemini unavailable)" }
    foreach ($definition in (Get-ActiveServiceDefinitions)) {
        if ($definition.Name -eq "Metro") {
            $process = Open-MetroWindow $definition "http://${phoneLanIp}:8000/api/v1"
            $processId = [int]$process.Id
            $processStart = $process.StartTime
            if ($null -eq $processStart -or $processStart -isnot [DateTime]) { $actualType = if ($null -eq $processStart) { "<null>" } else { $processStart.GetType().FullName }; throw "Process metadata for Metro did not contain a DateTime StartTime (actual type: $actualType)." }
            $entry = [pscustomobject]@{ Name = "Metro"; Port = 8081; Pid = $processId; StartedUtc = $processStart.ToUniversalTime().ToString("o") }
            $started += $entry; Write-State $started; $stateWritten = $true; Write-Host "Metro starting (PID $($process.Id))..."
            continue
        }
        $python = $definition.Path
        if ($definition.Name -eq "YOLO") { $python = Resolve-YoloPython; if (-not $python) { Write-Warning "YOLO skipped: no compatible environment found."; continue } }
        if ($definition.Name -eq "Speech" -and -not (Test-Path -LiteralPath $python -PathType Leaf)) { Write-Warning "Speech skipped: ai_engine\.venv_stt is not installed."; continue }
        if ($definition.Name -eq "Speech") { & $python -c "import faster_whisper" 2>$null; if ($LASTEXITCODE -ne 0) { Write-Warning "Speech skipped: faster-whisper is unavailable."; continue } }
        $hostAddress = if ($Phone -and $definition.Name -eq "Backend") { "0.0.0.0" } else { "127.0.0.1" }
        $process = Open-ServiceWindow $definition $python $hostAddress
        $processId = [int]$process.Id
        $processStart = $process.StartTime
        if ($null -eq $processStart -or $processStart -isnot [DateTime]) { $actualType = if ($null -eq $processStart) { "<null>" } else { $processStart.GetType().FullName }; throw "Process metadata for $($definition.Name) did not contain a DateTime StartTime (actual type: $actualType)." }
        $entry = [pscustomobject]@{ Name = [string]$definition.Name; Port = [int]$definition.Port; Pid = $processId; StartedUtc = $processStart.ToUniversalTime().ToString("o") }
        $started += $entry
        Write-State $started
        $stateWritten = $true
        Write-Host "$($definition.Name) starting (PID $($process.Id))..."
    }
    Write-State $started
    $failures = @()
    foreach ($entry in $started) { $definition = Get-ActiveServiceDefinitions | Where-Object { $_.Name -eq $entry.Name } | Select-Object -First 1; if ($null -eq $definition) { throw "No service definition exists for started service '$($entry.Name)'." }; $result = Wait-Ready $definition ([int]$entry.Pid); Write-Host ("{0,-12} {1,-7} {2}" -f $definition.Name, $definition.Port, $result); if ($result -eq "FAILED") { $failures += [string]$definition.Name } }
    Show-Status
    if ($failures.Count -gt 0) { throw "Startup failed for: $($failures -join ', ')." }
    if ($Phone) {
        Write-Host "Walklin phone services are ready. Samsung API: http://${phoneLanIp}:8000/api/v1"
        Write-Host "Keep the phone and laptop on the same private Wi-Fi; allow only private-network access to port 8000 if Windows Firewall prompts."
    } else { Write-Host "Walklin is ready: http://localhost:8000/dev/webrtc-test" }
} catch {
    $failure = $_
    $line = $failure.InvocationInfo.ScriptLineNumber
    $position = $failure.InvocationInfo.PositionMessage
    $stack = $failure.ScriptStackTrace
    $operation = if ($Mode -eq "Start") { "startup" } elseif ($Mode -eq "Restart") { "restart" } elseif ($Mode -eq "Stop") { "shutdown" } else { "operation" }
    Write-Error ("Walklin $operation failed: {0}`nException: {1}`nLocation: line {2}`n{3}`nScript stack:`n{4}" -f $failure.Exception.Message, $failure.Exception.GetType().FullName, $line, $position, $stack)
    if ($started.Count -gt 0) {
        Write-Warning "Cleaning up only processes launched by this invocation."
        foreach ($entry in $started) {
            $rootPid = [int]$entry.Pid
            if (Get-Process -Id $rootPid -ErrorAction SilentlyContinue) {
                $targets = @((Get-Descendants $rootPid) + $rootPid) | Select-Object -Unique
                foreach ($target in ($targets | Sort-Object -Descending)) { Stop-Process -Id $target -ErrorAction SilentlyContinue }
                Stop-ProcessTree $rootPid
            }
        }
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do { $remaining = @($started | Where-Object { (Get-ListeningPids ([int]$_.Port)).Count -gt 0 }); if ($remaining.Count -eq 0) { break }; Start-Sleep -Milliseconds 250 } while ([DateTime]::UtcNow -lt $deadline)
    }
    if ($stateWritten) { Remove-State }
    exit 1
} finally { $mutex.ReleaseMutex(); $mutex.Dispose() }
