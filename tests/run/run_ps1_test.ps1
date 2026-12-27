# Tests for run.ps1. Needs only PowerShell (pwsh); nothing is started because RDE_DRY_RUN=1 prints
# the docker commands, and the other cases use a stub docker. Run it in a container from the
# repository root:
#   docker run --rm -v "$PWD:/w:ro" -w /w \
#     mcr.microsoft.com/powershell:ubuntu-24.04@sha256:042240d57ec9e47e511033b92625a8d95875ee5860af3015992c248b58a8be81 \
#     pwsh -NoProfile -File tests/run/run_ps1_test.ps1
# (PowerShell 7.5.0, linux/amd64; the pin is recorded in docker/VERSIONS.md.)
# The stub docker is a /bin/sh script, so the cases that need it are skipped on Windows (the
# parse and dry run cases run everywhere).
$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$RunPs1 = Join-Path $RepoRoot 'run.ps1'
$Pwsh = (Get-Process -Id $PID).Path
$TmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("rde-ps1-test-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TmpRoot | Out-Null
$Failed = 0
$IsWin = ($PSVersionTable.PSVersion.Major -lt 6) -or $IsWindows

# Runs run.ps1 in a child pwsh with the given environment; returns Code and Out (stdout+stderr).
function Invoke-Run([hashtable]$Env, [string[]]$RunArgs = @()) {
    $saved = @{}
    foreach ($key in $Env.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $Env[$key])
    }
    try {
        $out = & $Pwsh -NoProfile -File $RunPs1 @RunArgs 2>&1 | ForEach-Object { "$_" }
        return @{ Code = $LASTEXITCODE; Out = ($out -join "`n") }
    } finally {
        foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    }
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-Run($Result, [int]$Code, [string]$Contains) {
    Assert-True ($Result.Code -eq $Code) "expected exit $Code, got $($Result.Code): $($Result.Out)"
    Assert-True ($Result.Out.Contains($Contains)) "output does not contain '$Contains': $($Result.Out)"
}

# A folder with a stub docker (a /bin/sh script) as its only content; it answers `info`
# according to $InfoRc and everything else with success.
function New-StubDocker([int]$InfoRc) {
    $dir = Join-Path $TmpRoot ([guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir | Out-Null
    $stub = Join-Path $dir 'docker'
    Set-Content -Path $stub -Value "#!/bin/sh`ncase `"`$1`" in info) exit $InfoRc ;; inspect) echo false ;; esac`nexit 0`n" -NoNewline
    & chmod +x $stub
    return $dir
}

# Every file and folder below $Dir with its time and, for a file, a hash of its content; $null
# when $Dir does not exist.
function Get-Snapshot([string]$Dir) {
    if (-not (Test-Path $Dir)) { return $null }
    $lines = Get-ChildItem -Recurse -Force $Dir | Sort-Object FullName | ForEach-Object {
        $hash = if ($_.PSIsContainer) { 'dir' } else { (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash }
        "$($_.FullName)|$($_.LastWriteTimeUtc.Ticks)|$hash"
    }
    return ($lines -join "`n")
}

function Test-Case([string]$Name, [scriptblock]$Body) {
    try {
        & $Body
        Write-Output "PASS $Name"
    } catch {
        Write-Output "FAIL $Name"
        [Console]::Error.WriteLine($_.Exception.Message)
        $script:Failed = 1
    }
}

$dry = @{ RDE_DRY_RUN = '1'; RDE_NO_BROWSER = '1'; RDE_PORT = '8080'; RDE_DATA_DIR = ''; RDE_CACHE_DIR = ''; RDE_PROFILE = ''; RDE_HTTPS = ''; RDE_PUBLISH_ADDRESS = ''; RDE_TLS__ENABLED = ''; RDE_ALLOWED_HOSTS = '' }

Test-Case 'parses_without_errors' {
    $tokens = $null
    $errors = $null
    [System.Management.Automation.Language.Parser]::ParseFile($RunPs1, [ref]$tokens, [ref]$errors) | Out-Null
    Assert-True ($errors.Count -eq 0) "parse errors: $($errors | ForEach-Object { $_.Message })"
}

Test-Case 'dry_run_quotes_data_dir_with_space' {
    $env1 = $dry.Clone()
    $env1['RDE_DATA_DIR'] = (Join-Path $TmpRoot 'My Data')
    $r = Invoke-Run $env1
    Assert-Run $r 0 "RDE_DATA_DIR=`"$(Join-Path $TmpRoot 'My Data')`""
    Assert-True ($r.Out.Contains('docker compose -p rde -f docker/compose.yml up -d')) "no compose up: $($r.Out)"
    Assert-True (-not (Test-Path (Join-Path $TmpRoot 'My Data'))) 'dry run created the data folder'
}

Test-Case 'dry_run_prints_url' {
    $r = Invoke-Run $dry
    Assert-Run $r 0 'http://localhost:8080'
}

Test-Case 'https_off_by_default' {
    $env1 = $dry.Clone()
    $env1['RDE_TLS__ENABLED'] = 'true'   # only RDE_HTTPS turns it on in the run script
    $r = Invoke-Run $env1
    Assert-Run $r 0 'http://localhost:8080'
    Assert-True (-not $r.Out.Contains('RDE_TLS__ENABLED')) "tls set without RDE_HTTPS: $($r.Out)"
    Assert-True ($r.Out.Contains('RDE_PUBLISH_ADDRESS=127.0.0.1 ')) "no default publish address: $($r.Out)"
}

Test-Case 'https_sets_tls_and_prints_https_url' {
    $env1 = $dry.Clone()
    $env1['RDE_HTTPS'] = '1'
    $r = Invoke-Run $env1
    Assert-Run $r 0 'https://localhost:8080'
    Assert-True ($r.Out.Contains('RDE_TLS__ENABLED=true')) "tls not set: $($r.Out)"
}

Test-Case 'publish_address_passed' {
    $env1 = $dry.Clone()
    $env1['RDE_PUBLISH_ADDRESS'] = '0.0.0.0'
    $r = Invoke-Run $env1
    Assert-Run $r 0 'RDE_PUBLISH_ADDRESS=0.0.0.0'
    Assert-True ($r.Out.Contains('http://localhost:8080')) "no local url: $($r.Out)"
    $env1['RDE_PUBLISH_ADDRESS'] = '192.0.2.7'
    Assert-Run (Invoke-Run $env1) 0 'http://192.0.2.7:8080'
}

Test-Case 'invalid_publish_address_exit_1' {
    foreach ($bad in 'localhost', '0.0.0.0:80', '::', 'a;b') {
        $env1 = $dry.Clone()
        $env1['RDE_PUBLISH_ADDRESS'] = $bad
        Assert-Run (Invoke-Run $env1) 1 'RDE_PUBLISH_ADDRESS must be an IP address'
    }
}

Test-Case 'help_says_there_is_no_login' {
    $r = Invoke-Run $dry @('help')
    Assert-Run $r 0 'RDE has no login'
    Assert-True ($r.Out.Contains('shows every session to whoever reaches it')) "no warning: $($r.Out)"
}

Test-Case 'allowed_hosts_passed_through' {
    $r = Invoke-Run $dry
    Assert-True (-not $r.Out.Contains('allowed_hosts') -and -not $r.Out.Contains('RDE_ALLOWED_HOSTS')) "added without being set: $($r.Out)"
    $env1 = $dry.Clone()
    $env1['RDE_ALLOWED_HOSTS'] = 'rde.lan,192.0.2.7'
    Assert-Run (Invoke-Run $env1) 0 'RDE_ALLOWED_HOSTS=rde.lan,192.0.2.7'
    $env1 = $dry.Clone()
    $env1['RDE_PUBLISH_ADDRESS'] = '192.0.2.7'
    $r = Invoke-Run $env1
    Assert-Run $r 0 '192.0.2.7 must be in allowed_hosts'
    Assert-True (-not $r.Out.Contains('RDE_ALLOWED_HOSTS=')) "address added silently: $($r.Out)"
    Assert-Run (Invoke-Run $dry @('help')) 0 'RDE_ALLOWED_HOSTS'
}

Test-Case 'dev_dry_run_prints_vite_url' {
    $r = Invoke-Run $dry @('dev')
    Assert-Run $r 0 'http://localhost:5173'
    Assert-True ($r.Out.Contains('docker compose -f docker/compose.dev.yml up -d backend-dev web-dev')) "no dev compose: $($r.Out)"
}

Test-Case 'demo_dry_run_prints_copy_and_demo_dirs' {
    $env1 = $dry.Clone()
    $env1['RDE_DATA_DIR'] = (Join-Path $TmpRoot 'mine')   # ignored by demo
    $demo = Join-Path $RepoRoot '.rde_demo'
    $before = Get-Snapshot $demo
    $r = Invoke-Run $env1 @('demo')
    Assert-Run $r 0 'demo: ignoring RDE_DATA_DIR and RDE_CACHE_DIR'
    Assert-True ($r.Out.Contains('Copy-Item -Recurse')) "no copy command: $($r.Out)"
    Assert-True ($r.Out.Contains('.tar.xz')) "the sample archive is not copied: $($r.Out)"
    Assert-True ($r.Out.Contains('drive_short_v3')) "the synthetic drive is not copied: $($r.Out)"
    Assert-True ($r.Out.Contains("RDE_DATA_DIR=$(Join-Path $demo 'data') RDE_CACHE_DIR=$(Join-Path $demo 'cache')")) "demo dirs not passed to docker: $($r.Out)"
    Assert-True ($r.Out.Contains('docker compose -p rde -f docker/compose.yml up -d')) "no compose up: $($r.Out)"
    # A demo run of the developer may have left .rde_demo: the dry run must leave it as it was.
    $after = Get-Snapshot $demo
    Assert-True ($before -eq $after) 'dry run created or changed .rde_demo'
}

Test-Case 'demo_rerun_while_the_demo_runs_stops_it_first' {
    $r = Invoke-Run $dry @('demo')
    Assert-Run $r 0 'docker compose -p rde -f docker/compose.yml stop'
    $lines = $r.Out -split "`n"
    $stop = [array]::FindIndex($lines, [Predicate[string]] { param($l) $l.Contains('docker compose -p rde -f docker/compose.yml stop') })
    $copy = [array]::FindIndex($lines, [Predicate[string]] { param($l) $l.StartsWith('Copy-Item') })
    Assert-True ($stop -ge 0 -and $copy -ge 0 -and $stop -lt $copy) "dry run must print the stop before the copy: $($r.Out)"
}

Test-Case 'stop_dry_run_runs_down' {
    $r = Invoke-Run $dry @('stop')
    Assert-Run $r 0 'docker compose -p rde -f docker/compose.yml down'
}

Test-Case 'unknown_verb_exit_1' {
    $r = Invoke-Run $dry @('frobnicate')
    Assert-Run $r 1 'usage:'
}

Test-Case 'invalid_port_exit_1' {
    $env1 = $dry.Clone()
    $env1['RDE_PORT'] = 'http'
    Assert-Run (Invoke-Run $env1) 1 'RDE_PORT must be a number'
}

Test-Case 'invalid_health_timeout_exit_1' {
    foreach ($bad in 'abc', '0', '1.5') {
        $env1 = $dry.Clone()
        $env1['RDE_HEALTH_TIMEOUT'] = $bad
        Assert-Run (Invoke-Run $env1) 1 'RDE_HEALTH_TIMEOUT must be a number'
    }
}

if (-not $IsWin) {
    Test-Case 'docker_missing_exit_2' {
        $empty = Join-Path $TmpRoot 'empty'
        New-Item -ItemType Directory -Path $empty | Out-Null
        Assert-Run (Invoke-Run @{ PATH = $empty; RDE_NO_BROWSER = '1' }) 2 'Docker is not installed'
    }

    Test-Case 'daemon_down_exit_3' {
        $stub = New-StubDocker 1
        Assert-Run (Invoke-Run @{ PATH = $stub; RDE_NO_BROWSER = '1' }) 3 'Docker is installed but not running'
    }

    Test-Case 'port_busy_exit_4' {
        $stub = New-StubDocker 0
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
        $listener.Start()
        try {
            $port = $listener.LocalEndpoint.Port
            $env1 = @{ PATH = $stub; RDE_NO_BROWSER = '1'; RDE_PORT = "$port"; RDE_DATA_DIR = (Join-Path $TmpRoot 'd'); RDE_CACHE_DIR = (Join-Path $TmpRoot 'c') }
            Assert-Run (Invoke-Run $env1) 4 "Port $port is already in use; set RDE_PORT"
        } finally {
            $listener.Stop()
        }
    }
}

Remove-Item -Recurse -Force $TmpRoot -ErrorAction SilentlyContinue
exit $Failed
