$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $root
try {
    & node (Join-Path $PSScriptRoot "test-sse-streaming.mjs")
    exit $LASTEXITCODE
} finally {
    Pop-Location
}