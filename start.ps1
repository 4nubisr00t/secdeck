# Launch SecDeck (Hono + Pi SDK + React)
# Usage: .\start.ps1 [-Port 4100]
param(
    [int]$Port = 4100
)

if (-not $env:PI_SKIP_VERSION_CHECK) { $env:PI_SKIP_VERSION_CHECK = "1" }
if (-not $env:HOST) { $env:HOST = "127.0.0.1" }
$env:PORT = "$Port"

Write-Host "Starting SecDeck on http://$($env:HOST):$Port ..." -ForegroundColor Cyan
Set-Location $PSScriptRoot
npm start
