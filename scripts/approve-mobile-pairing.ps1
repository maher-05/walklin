# Walklin accessible mobile pairing - operator-side only.
# Run on the Windows backend host while scripts/start-hybrid.ps1 is running.
# The phone never sees or types the operator approval code.
[CmdletBinding()]
param(
    [string]$ApiBase = "http://127.0.0.1:8000/api/v1"
)
$ErrorActionPreference = "Stop"
if ($ApiBase -notmatch '^http://127\.0\.0\.1(?::\d+)?/api/v1/?$') {
    throw "Approval is localhost-only. Use http://127.0.0.1:8000/api/v1"
}
$ApiBase = $ApiBase.TrimEnd('/')
Write-Host ""
Write-Host "WALKLIN - ACCESSIBLE MOBILE PAIRING (BACKEND OPERATOR)"
Write-Host "The pairing code is entered on this laptop, never on the phone."
$secretInput = Read-Host "Enter the currently valid six-digit backend pairing code" -AsSecureString
$operatorCode = [System.Net.NetworkCredential]::new("", $secretInput).Password
try {
    if ($operatorCode -notmatch '^\d{6}$') { throw "Operator code must have six digits." }
    $body = @{ operator_code = $operatorCode } | ConvertTo-Json -Compress
    $result = Invoke-RestMethod -Method POST -Uri "$ApiBase/pairing/admin/requests" -Body $body -ContentType "application/json"
    $requests = @($result.requests | Where-Object { $_.status -eq "pending" })
    if ($requests.Count -eq 0) {
        Write-Host "No pending phone pairing requests. Ask the user to select 'Connect to Walklin' first."
        return
    }
    Write-Host ""
    $requests | Select-Object request_id, device_name, expires_at | Format-Table -AutoSize
    $requestId = (Read-Host "Paste the exact request_id of the phone to approve or reject").Trim()
    if (-not ($requests | Where-Object { $_.request_id -eq $requestId })) {
        throw "That request_id is not in the pending list."
    }
    $choice = (Read-Host "Type A to approve or R to reject").Trim().ToUpperInvariant()
    if ($choice -notin @("A", "R")) {
        Write-Host "Cancelled. No pairing approval was issued."
        return
    }
    $decision = if ($choice -eq "A") { "approve" } else { "reject" }
    Invoke-RestMethod -Method POST -Uri "$ApiBase/pairing/admin/requests/$requestId/$decision" -Body $body -ContentType "application/json" | Out-Null
    Write-Host "Decision submitted: $decision. The phone can now check its request status."
} finally {
    $operatorCode = $null
    $secretInput = $null
}
