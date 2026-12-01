[CmdletBinding()]
param(
    [switch]$InstallDependencies,
    [string]$LanIp
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
$dockerEnv = Join-Path $repoRoot "docker\.env.docker"
$dockerTemplate = Join-Path $repoRoot "docker\.env.docker.example"
$multimediaEnv = Join-Path $repoRoot "multimedia\.env"
$multimediaTemplate = Join-Path $repoRoot "multimedia\.env.example"
$mobileEnv = Join-Path $repoRoot "mobile\.env"
$mobileTemplate = Join-Path $repoRoot "mobile\.env.example"

function Write-Info([string]$Message) { Write-Host "[walklin] $Message" }
function Write-Warn([string]$Message) { Write-Warning $Message }
function Require-Command([string]$Name) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        Write-Warn "$Name was not found on PATH."
        return $false
    }
    return $true
}
function Read-EnvMap([string]$Path) {
    $map = @{}
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $map }
    foreach ($line in Get-Content -LiteralPath $Path) {
        if ($line -match '^\s*([^#=][^=]*)=(.*)$') {
            $map[$matches[1].Trim()] = $matches[2].Trim().Trim('"').Trim("'")
        }
    }
    return $map
}
function Ensure-Template([string]$Path, [string]$Template) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        return
    }
    if (-not (Test-Path -LiteralPath $Template -PathType Leaf)) {
        throw "Template not found: $Template"
    }
    Copy-Item -LiteralPath $Template -Destination $Path
    Write-Info "Created ignored configuration file: $Path"
}
function Set-EnvValue([string]$Path, [string]$Name, [string]$Value) {
    $lines = @(Get-Content -LiteralPath $Path)
    $pattern = '^\s*' + [regex]::Escape($Name) + '\s*='
    $found = $false
    $updated = foreach ($line in $lines) {
        if ($line -match $pattern) {
            $found = $true
            $Name + "=" + $Value
        } else {
            $line
        }
    }
    if (-not $found) { $updated += $Name + "=" + $Value }
    [System.IO.File]::WriteAllLines($Path, [string[]]$updated, (New-Object System.Text.UTF8Encoding($false)))
}
function New-WorkerToken {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    [Convert]::ToBase64String($bytes).Replace("+", "-").Replace("/", "_").TrimEnd("=")
}
function Read-SecretPlaintext([string]$Prompt) {
    $secure = Read-Host -Prompt $Prompt -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Is-Placeholder([string]$Value) {
    return [string]::IsNullOrWhiteSpace($Value) -or $Value -match '^(replace-with-|your_local_|<.*>)'
}

Write-Info "Repository: $repoRoot"
Write-Info "Checking required tools..."
foreach ($tool in @("git", "node", "npm", "docker")) { [void](Require-Command $tool) }
if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3.12 --version
} else {
    Write-Warn "Python launcher 'py' was not found. Install Python 3.12 and enable the launcher."
}
if (Get-Command docker -ErrorAction SilentlyContinue) {
    try { & docker version --format '{{.Server.Version}}' } catch { Write-Warn "Docker Engine is not responding. Start Docker Desktop with Linux containers." }
}

Ensure-Template $dockerEnv $dockerTemplate
Ensure-Template $multimediaEnv $multimediaTemplate
Ensure-Template $mobileEnv $mobileTemplate
$parsedLan = $null
if ($LanIp) {
    if (-not [Net.IPAddress]::TryParse($LanIp, [ref]$parsedLan) -or $parsedLan.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) {
        throw "LanIp must be a valid IPv4 address."
    }
    Set-EnvValue $mobileEnv "EXPO_PUBLIC_API_BASE_URL" ("http://{0}:8000/api/v1" -f $parsedLan.IPAddressToString)
    Write-Info "Configured the mobile public API URL for the supplied LAN address."
}
$dockerValues = Read-EnvMap $dockerEnv
$multimediaValues = Read-EnvMap $multimediaEnv

$tokenNames = @("WALKLIN_AI_ENGINE_TOKEN", "WALKLIN_DETECTION_ENGINE_TOKEN", "WALKLIN_STT_ENGINE_TOKEN")
$tokens = @($tokenNames | ForEach-Object { [string]$dockerValues[$_] })
$usableTokens = @($tokens | Where-Object { -not (Is-Placeholder $_) })
if ($usableTokens.Count -eq 0) {
    $sharedToken = New-WorkerToken
    foreach ($name in $tokenNames) { Set-EnvValue $dockerEnv $name $sharedToken }
    Write-Info "Generated one shared worker token and stored it only in the ignored Docker environment file."
} elseif ($usableTokens.Count -eq 3 -and @($usableTokens | Select-Object -Unique).Count -eq 1) {
    Write-Info "Existing shared worker token preserved."
} elseif ($usableTokens.Count -lt 3) {
    $sharedToken = $usableTokens[0]
    foreach ($name in $tokenNames) { Set-EnvValue $dockerEnv $name $sharedToken }
    Write-Info "Completed missing worker-token fields using the existing token."
} else {
    $answer = Read-Host "Worker-token values differ. Replace all three with one new token? (Y/N)"
    if ($answer -notmatch '^(?i)y$') { throw "Worker tokens must match; no values were changed." }
    $sharedToken = New-WorkerToken
    foreach ($name in $tokenNames) { Set-EnvValue $dockerEnv $name $sharedToken }
    Write-Info "Replaced mismatched worker tokens with one new shared token."
}

$dbPassword = [string]$dockerValues["DB_PASSWORD"]
if (Is-Placeholder $dbPassword) {
    $existingMultimediaPassword = [string]$multimediaValues["DB_PASSWORD"]
    if (-not (Is-Placeholder $existingMultimediaPassword)) {
        Set-EnvValue $dockerEnv "DB_PASSWORD" $existingMultimediaPassword
        Write-Info "Reused the existing multimedia PostgreSQL password; no password rotation was attempted."
    } else {
        $dbPassword = Read-SecretPlaintext "Enter the existing/new local PostgreSQL password (input hidden)"
        if ([string]::IsNullOrWhiteSpace($dbPassword)) { throw "A non-empty PostgreSQL password is required." }
        Set-EnvValue $dockerEnv "DB_PASSWORD" $dbPassword
        Set-EnvValue $multimediaEnv "DB_PASSWORD" $dbPassword
        $dbPassword = $null
        Write-Info "Stored the supplied password only in ignored local configuration files."
    }
} elseif (-not (Is-Placeholder ([string]$multimediaValues["DB_PASSWORD"]))) {
    Write-Info "Existing database passwords preserved; no password rotation was attempted."
} else {
    Set-EnvValue $multimediaEnv "DB_PASSWORD" $dbPassword
    Write-Info "Filled multimedia configuration from the existing Docker database password."
}

if (-not $dockerValues["DB_NAME"]) { Set-EnvValue $dockerEnv "DB_NAME" "walklin" }
elseif ($dockerValues["DB_NAME"] -ne "walklin") { Write-Warn "DB_NAME=$($dockerValues['DB_NAME']) preserved, but hybrid startup requires DB_NAME=walklin." }
if (-not $dockerValues["WALKLIN_MULTIMEDIA_MODE"]) { Set-EnvValue $dockerEnv "WALKLIN_MULTIMEDIA_MODE" "real" }
if (-not $dockerValues["WALKLIN_MULTIMEDIA_EMBEDDINGS"]) { Set-EnvValue $dockerEnv "WALKLIN_MULTIMEDIA_EMBEDDINGS" "0" }
if (-not $dockerValues["WALKLIN_AUTO_ANALYSIS_ENABLED"]) { Set-EnvValue $dockerEnv "WALKLIN_AUTO_ANALYSIS_ENABLED" "0" }

$checkpoint = Join-Path $repoRoot "ai_engine\models\yolo26n.pt"
if (Test-Path -LiteralPath $checkpoint -PathType Leaf) {
    Write-Info "YOLO checkpoint found: ai_engine/models/yolo26n.pt"
} else {
    Write-Warn "YOLO checkpoint is missing: $checkpoint"
    Write-Warn "Obtain the approved yolo26n.pt from the project's trusted model handoff and place it at that path; do not use an unverified download."
}

git check-ignore -q -- docker/.env.docker
if ($LASTEXITCODE -ne 0) { Write-Warn "Git does not currently report docker/.env.docker as ignored." }
git check-ignore -q -- multimedia/.env
if ($LASTEXITCODE -ne 0) { Write-Warn "Git does not currently report multimedia/.env as ignored." }
git check-ignore -q -- mobile/.env
if ($LASTEXITCODE -ne 0) { Write-Warn "Git does not currently report mobile/.env as ignored." }
Write-Info "Secret-file ignore checks completed without printing secret values."

if ($InstallDependencies) {
    Write-Info "Installing declared Windows dependencies..."
    if (-not (Get-Command py -ErrorAction SilentlyContinue)) { throw "Python launcher 'py' is required for -InstallDependencies." }
    if (-not (Test-Path (Join-Path $repoRoot "backend\.venv312\Scripts\python.exe"))) {
        & py -3.12 -m venv (Join-Path $repoRoot "backend\.venv312")
    }
    & (Join-Path $repoRoot "backend\.venv312\Scripts\python.exe") -m pip install -r (Join-Path $repoRoot "backend\requirements-dev.txt")
    if (-not (Test-Path (Join-Path $repoRoot "ai_engine\.venv_detection\Scripts\python.exe"))) {
        & py -3.11 -m venv (Join-Path $repoRoot "ai_engine\.venv_detection")
    }
    & (Join-Path $repoRoot "ai_engine\.venv_detection\Scripts\python.exe") -m pip install -r (Join-Path $repoRoot "ai_engine\requirements-detection.txt")
    Push-Location (Join-Path $repoRoot "mobile")
    try { npm.cmd ci } finally { Pop-Location }
    Push-Location (Join-Path $repoRoot "web")
    try { npm.cmd ci } finally { Pop-Location }
} else {
    Write-Info "Dependency installation was not requested. Use the documented venv commands, mobile/npm ci, web/npm ci, or rerun with -InstallDependencies."
}

if (Get-Command docker -ErrorAction SilentlyContinue) {
    $existingVolume = @(docker volume ls --format '{{.Name}}' 2>$null | Where-Object { $_ -eq 'walklin_postgres_data' })
    if ($existingVolume.Count -gt 0) { Write-Info "Existing walklin_postgres_data volume detected; it will be preserved." }
    else { Write-Info "No existing PostgreSQL volume detected; the first hybrid start will create one." }
}

if (-not $dockerValues["GEMINI_API_KEY"]) {
    Write-Info "Gemini remains optional. Obtain a key from Google AI Studio and add it only to ignored docker/.env.docker if needed."
}
Write-Info "Setup configuration is ready. No database initialization, migration, credential rotation, or model download was performed."
