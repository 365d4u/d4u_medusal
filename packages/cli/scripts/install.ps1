#requires -Version 5.1
& {
    $ErrorActionPreference = 'Stop'
    $npm = if ($env:OS -eq 'Windows_NT') { 'npm.cmd' } else { 'npm' }
    $cli = if ($env:OS -eq 'Windows_NT') { 'd4u.cmd' } else { 'd4u' }
    $major = & node -p 'parseInt(process.versions.node)'
    if ($LASTEXITCODE -ne 0 -or [int]$major -lt 22) { throw 'd4u requires Node.js 22 or newer.' }
    Get-Command $npm -ErrorAction Stop | Out-Null

    $baseUrl = if ($env:D4U_CLI_DIST_URL) { $env:D4U_CLI_DIST_URL } else { '__BASE_URL__' }
    $dir = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $dir | Out-Null
    try {
        $tgz = Join-Path $dir 'release.tgz'
        $download = @'
__DOWNLOAD__
'@
        $download | & node - $baseUrl $tgz
        if ($LASTEXITCODE -ne 0) { throw 'd4u download or SHA-256 verification failed.' }
        & $npm install -g $tgz
        if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
        & $cli skill sync
        if ($LASTEXITCODE -ne 0) { throw 'Run d4u skill sync to retry.' }
        Write-Host 'Installation complete. Run d4u login'
    } finally {
        Remove-Item -LiteralPath $dir -Recurse -Force
    }
}
