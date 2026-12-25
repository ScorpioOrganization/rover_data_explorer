# Starts Rover Data Explorer (RDE) in Docker on Windows (PowerShell 5.1 or 7). Needs only Docker
# Desktop. Usage: ./run.ps1 [start|demo|dev|stop|logs]   (default: start)
#   start  build the image when it is missing or outdated, start RDE, open the browser
#   demo   like start, but with demo data (the sample session and trimmed real sessions from
#          fixtures/) copied to .rde_demo\data here, with its own cache in .rde_demo\cache. For
#          trying RDE without your own data; RDE_DATA_DIR and RDE_CACHE_DIR are ignored
#   dev    developer mode: Vite dev server with live reload plus cargo watch
#   stop   stop RDE and the dev services
#   logs   follow the server log (`logs dev` follows the dev services)
#
# Settings (environment variables; all documented in docs/configuration.md):
#   RDE_DATA_DIR        folder with the recorder sessions, mounted read only. Default ~/rover_data
#                       (ignored by demo)
#   RDE_CACHE_DIR       folder for RDE's own cache, the only place RDE writes. Default .rde_cache here
#                       (ignored by demo)
#   RDE_PORT            host port. Default 8080
#   RDE_PUBLISH_ADDRESS host address the port is published on: IPv4, or IPv6 in brackets. Default
#                       127.0.0.1 (this machine only). RDE has no login: publishing it on another
#                       address shows every session to whoever reaches it
#   RDE_HTTPS=1         serve https with a self signed certificate kept in the cache folder
#   RDE_ALLOWED_HOSTS   host names and addresses the server accepts besides localhost, comma
#                       separated. Set, it replaces the allowed_hosts list of rde.toml
#   RDE_PROFILE         resource profile: default or small. Default default
#   RDE_NO_BROWSER=1    do not open a browser
#   RDE_DRY_RUN=1       print the docker commands, run nothing, create nothing
#   RDE_HEALTH_TIMEOUT  seconds to wait for the server to become healthy. Default 60
#
# Exit codes: 0 ok, 1 bad usage or setting, 2 Docker missing, 3 Docker daemon not running,
# 4 port in use, 5 server did not become healthy.
$ErrorActionPreference = 'Stop'

$Root = $PSScriptRoot
$CallerDir = (Get-Location).Path
$Image = 'rde:local'            # image built from docker/Dockerfile (compose.yml names it too)
$Container = 'rde'              # container_name in docker/compose.yml
$DevPort = 5173                 # Vite dev server port, published by docker/compose.dev.yml
$Verb = if ($args.Count -ge 1) { [string]$args[0] } else { 'start' }
$Extra = if ($args.Count -ge 2) { [string]$args[1] } else { '' }

function Test-Flag([string]$Value) { return ($Value -ne '' -and $Value -ne '0') }
$DryRun = Test-Flag "$env:RDE_DRY_RUN"

function Stop-Script([int]$Code, [string]$Message) {
    [Console]::Error.WriteLine($Message)
    exit $Code
}

function Write-Usage {
    [Console]::Error.WriteLine(@'
usage: ./run.ps1 [start|demo|dev|stop|logs]
  start        build if needed, start RDE and open http://localhost:8080 (default)
  demo         like start, with demo data from fixtures/ (no data of your own needed)
  dev          developer mode with live reload on http://localhost:5173
  stop         stop RDE and the dev services
  logs [dev]   follow the log of RDE (or of the dev services)
Settings are environment variables, see docs/configuration.md. Among them:
  RDE_HTTPS=1          serve https and open https://localhost:<port>
  RDE_PUBLISH_ADDRESS  host address the port is published on, default 127.0.0.1. RDE has no login:
                       publishing it on another address shows every session to whoever reaches it
  RDE_ALLOWED_HOSTS    names and addresses other machines use for this one, comma separated
'@)
}

# Absolute form of a path; a relative path is relative to where the script was called.
function Get-AbsPath([string]$Path) {
    if (-not [System.IO.Path]::IsPathRooted($Path)) { $Path = Join-Path $CallerDir $Path }
    return [System.IO.Path]::GetFullPath($Path)
}

# Runs docker, or prints the command (with the environment) in a dry run. A value with a space is
# printed in double quotes.
function Invoke-Docker([string[]]$DockerArgs) {
    if ($DryRun) {
        $text = ($DockerArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
        $vars = foreach ($name in 'RDE_DATA_DIR', 'RDE_CACHE_DIR', 'RDE_PORT', 'RDE_PROFILE', 'RDE_UID', 'RDE_GID', 'RDE_PUBLISH_ADDRESS', 'RDE_TLS__ENABLED', 'RDE_ALLOWED_HOSTS') {
            $value = [Environment]::GetEnvironmentVariable($name)
            if (-not $value) { continue }
            if ($value -match '\s') { $value = '"' + $value + '"' }
            "$name=$value"
        }
        Write-Output ("$($vars -join ' ') docker $text")
    } else {
        & docker @DockerArgs
    }
}

# Runs docker quietly and returns whether it succeeded (a failing docker is not an error here).
# Windows PowerShell 5.1 turns native stderr output into a terminating error under
# $ErrorActionPreference = 'Stop', so the preference is 'Continue' while docker runs and only
# $LASTEXITCODE decides.
function Test-Docker([string[]]$DockerArgs) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & docker @DockerArgs 2>&1 | Out-Null
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $saved
    }
}

# Output of docker (trimmed), or an empty string when it fails; same error handling as Test-Docker.
function Get-DockerText([string[]]$DockerArgs) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & docker @DockerArgs 2>$null
        if ($LASTEXITCODE -ne 0) { return '' }
        return ("$out").Trim()
    } finally {
        $ErrorActionPreference = $saved
    }
}

$Compose = @('compose', '-p', 'rde', '-f', 'docker/compose.yml')
$ComposeDev = @('compose', '-f', 'docker/compose.dev.yml')

function Test-PortInUse([int]$Port, [string]$Address) {
    $family = if ($Address.Contains(':')) { 'InterNetworkV6' } else { 'InterNetwork' }
    $client = New-Object System.Net.Sockets.TcpClient -ArgumentList ([System.Net.Sockets.AddressFamily]$family)
    try {
        $client.Connect($Address, $Port)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Assert-Port([int]$Port, [string]$Hint, [string]$Address = '127.0.0.1') {
    if (Test-PortInUse $Port $Address) { Stop-Script 4 "Port $Port is already in use; $Hint" }
}

function Assert-Docker {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Stop-Script 2 'Docker is not installed. Install Docker Desktop (https://docs.docker.com/get-docker/) and run ./run.ps1 again.'
    }
    if (-not (Test-Docker @('info'))) {
        Stop-Script 3 'Docker is installed but not running. Start Docker Desktop and run ./run.ps1 again.'
    }
    if (-not (Test-Docker @('compose', 'version'))) {
        Stop-Script 2 "Docker Compose v2 is not installed ('docker compose' does not work). Update Docker Desktop."
    }
}

# Settings, resolved to absolute paths. Environment variables, because the compose files read them.
$portText = if ($env:RDE_PORT) { $env:RDE_PORT } else { '8080' }
if ($portText -notmatch '^\d+$' -or [int]$portText -lt 1 -or [int]$portText -gt 65535) {
    Stop-Script 1 "RDE_PORT must be a number between 1 and 65535 (got '$portText')."
}
$Port = [int]$portText
$DemoDir = Join-Path $Root '.rde_demo'   # demo mode: data copied from fixtures/ (data) and RDE's cache (cache)
if ($Verb -eq 'demo') {
    # Demo means demo data: the folders of the environment are not used.
    if ($env:RDE_DATA_DIR -or $env:RDE_CACHE_DIR) {
        [Console]::Error.WriteLine('demo: ignoring RDE_DATA_DIR and RDE_CACHE_DIR (demo data and its own cache are used)')
    }
    $env:RDE_DATA_DIR = Join-Path $DemoDir 'data'
    $env:RDE_CACHE_DIR = Join-Path $DemoDir 'cache'
} else {
    $dataText = if ($env:RDE_DATA_DIR) { $env:RDE_DATA_DIR } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) 'rover_data' }
    $cacheText = if ($env:RDE_CACHE_DIR) { $env:RDE_CACHE_DIR } else { Join-Path $Root '.rde_cache' }
    $env:RDE_DATA_DIR = Get-AbsPath $dataText
    $env:RDE_CACHE_DIR = Get-AbsPath $cacheText
}
$env:RDE_PORT = "$Port"
if (-not $env:RDE_PROFILE) { $env:RDE_PROFILE = 'default' }
if (-not $env:RDE_PUBLISH_ADDRESS) { $env:RDE_PUBLISH_ADDRESS = '127.0.0.1' }
# $UrlHost is what the printed address names, $ProbeHost what the port check connects to.
$UrlHost = 'localhost'
$ProbeHost = '127.0.0.1'
$publish = $env:RDE_PUBLISH_ADDRESS
if ($publish -eq '[::1]') {
    $ProbeHost = '::1'
} elseif (@('127.0.0.1', '0.0.0.0', '[::]') -notcontains $publish) {
    if ($publish -notmatch '\A(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:.]+\])\z') {
        Stop-Script 1 "RDE_PUBLISH_ADDRESS must be an IP address, IPv6 in brackets (got '$publish')."
    }
    $UrlHost = $publish
    $ProbeHost = $publish.Trim('[', ']')
    # Never added for the user: allowed_hosts guards against DNS rebinding.
    if (@('start', 'demo') -contains $Verb) {
        [Console]::Error.WriteLine("$publish must be in allowed_hosts, else the server answers 403: set RDE_ALLOWED_HOSTS or allowed_hosts in docker/rde.toml.")
    }
}
# Only RDE_HTTPS decides here, so the printed address matches what the server speaks.
if (Test-Flag "$env:RDE_HTTPS") {
    $Scheme = 'https'
    $env:RDE_TLS__ENABLED = 'true'
} else {
    $Scheme = 'http'
    Remove-Item Env:RDE_TLS__ENABLED -ErrorAction SilentlyContinue
}
# Docker Desktop handles file ownership of bind mounts on Windows; the container user is fixed.
$env:RDE_UID = '1000'
$env:RDE_GID = '1000'
$healthText = if ($env:RDE_HEALTH_TIMEOUT) { $env:RDE_HEALTH_TIMEOUT } else { '60' }
if ($healthText -notmatch '^\d{1,6}$' -or [int]$healthText -lt 1) {
    Stop-Script 1 "RDE_HEALTH_TIMEOUT must be a number of seconds, 1 or more (got '$healthText')."
}
$HealthTimeout = [int]$healthText
$GitRev = ''
if ((Test-Path (Join-Path $Root '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    $ErrorActionPreference = 'Continue'   # native stderr must not raise in Windows PowerShell 5.1
    $GitRev = ("$(& git -C $Root rev-parse HEAD 2>$null)").Trim()
    if ($LASTEXITCODE -ne 0) { $GitRev = '' }
    $ErrorActionPreference = 'Stop'
}
if ($GitRev) { $env:GIT_REV = $GitRev } else { Remove-Item Env:GIT_REV -ErrorAction SilentlyContinue }

# Creates the data and cache folders (Docker would create them as root or not at all).
function New-Folders {
    if (-not (Test-Path -LiteralPath $env:RDE_DATA_DIR)) {
        New-Item -ItemType Directory -Force -Path $env:RDE_DATA_DIR | Out-Null
        Write-Output "Created empty data folder $($env:RDE_DATA_DIR). Put recorder sessions into it, or set RDE_DATA_DIR to the folder that holds them."
    }
    New-Item -ItemType Directory -Force -Path $env:RDE_CACHE_DIR | Out-Null
}

# True when the image is missing or built from another commit than HEAD.
function Test-NeedBuild {
    if (-not (Test-Docker @('image', 'inspect', $Image))) { return $true }
    if (-not $GitRev) { return $false }
    $label = Get-DockerText @('image', 'inspect', '-f', '{{ index .Config.Labels "rde.git_rev" }}', $Image)
    return ($label -ne $GitRev)
}

function Test-ContainerRunning {
    return ((Get-DockerText @('inspect', '-f', '{{.State.Running}}', $Container)) -eq 'true')
}

# Polls once a second; returns an empty string when healthy, else the reason. 'unhealthy' does not
# end the wait (the health check reports it after a few failed tries while the server may still be
# starting), so RDE_HEALTH_TIMEOUT alone decides.
function Wait-Healthy {
    for ($i = 0; $i -lt $HealthTimeout; $i++) {
        $status = Get-DockerText @('inspect', '-f', '{{.State.Health.Status}}', $Container)
        if ($status -eq 'healthy') { return '' }
        Start-Sleep -Seconds 1
    }
    return "The server did not become healthy within $HealthTimeout s."
}

function Open-Browser([string]$Url) {
    if (Test-Flag "$env:RDE_NO_BROWSER") { return }
    try { Start-Process $Url } catch { }
}

function Invoke-Start {
    $url = "${Scheme}://${UrlHost}:$Port"
    if ($DryRun) {
        Write-Output "# dry run: build first when the image $Image is missing or built from another commit"
        Invoke-Docker ($Compose + @('build'))
        Invoke-Docker ($Compose + @('up', '-d'))
        Write-Output "Dry run: nothing started. RDE would run at $url"
        return
    }
    Assert-Docker
    New-Folders
    if (-not (Test-ContainerRunning)) {
        Assert-Port $Port 'set RDE_PORT to another port, for example $env:RDE_PORT=8081; ./run.ps1' $ProbeHost
    }
    if (Test-NeedBuild) {
        Write-Output "Building the image $Image (the first build takes several minutes)..."
        & docker @($Compose + @('build'))
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    & docker @($Compose + @('up', '-d'))
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $failure = Wait-Healthy
    if ($failure) {
        [Console]::Error.WriteLine("$failure Last log lines:")
        # Native stderr redirection raises under 'Stop' in Windows PowerShell 5.1: use 'Continue' here.
        $ErrorActionPreference = 'Continue'
        & docker @($Compose + @('logs', '--tail', '20')) 2>&1 | ForEach-Object { [Console]::Error.WriteLine("$_") }
        & docker @($Compose + @('down')) 2>&1 | Out-Null
        exit 5
    }
    Write-Output "Rover Data Explorer is running at $url"
    if ($Verb -eq 'demo') {
        Write-Output "demo data: $($env:RDE_DATA_DIR) (synthetic sample + trimmed real sessions)"
        Write-Output 'Stop it with ./run.ps1 stop'
    } else {
        Write-Output "Sessions are read from $($env:RDE_DATA_DIR). Stop it with ./run.ps1 stop"
    }
    Open-Browser $url
}

# Prints a command in a dry run (a value with a space is printed in double quotes), else runs the
# script block.
function Invoke-Step([string]$Text, [scriptblock]$Action) {
    if ($DryRun) { Write-Output $Text } else { & $Action }
}

# Rebuilds the demo data folder from the fixtures (so it always matches the checkout and is never
# edited by hand), then starts exactly like `start`. The folder itself is kept and only its content
# replaced: a running demo container has it bind mounted, and a new folder would not show.
# A running RDE container is stopped before the folder is emptied.
function Invoke-Demo {
    $fx = Join-Path $Root 'fixtures'
    $sample = @(Get-ChildItem -LiteralPath (Join-Path $fx 'sample') -Filter '*.tar.xz' -ErrorAction SilentlyContinue)
    $real = Join-Path (Join-Path $fx 'real') 'local-v1'
    if ($sample.Count -eq 0 -or -not (Test-Path -LiteralPath $real -PathType Container)) {
        Stop-Script 1 "The demo data is missing: fixtures/sample and fixtures/real/local-v1 are not in $Root."
    }
    $data = $env:RDE_DATA_DIR
    if ($DryRun) {
        Write-Output '# dry run: stop RDE when it runs, then rebuild the demo data folder from the fixtures'
        Invoke-Docker ($Compose + @('stop'))
    } else {
        Assert-Docker
        # A running container has the folder mounted: stop it first so it never serves the folder
        # half emptied. The start below brings it up again on the new content.
        if (Test-ContainerRunning) {
            Write-Output 'Stopping the running RDE before the demo data is replaced...'
            & docker @($Compose + @('stop'))
            # Never empty a folder a container may still serve.
            if ($LASTEXITCODE -ne 0) { Stop-Script 1 'Could not stop the running RDE; the demo data was left as it is.' }
        }
    }
    Invoke-Step "New-Item -ItemType Directory -Force -Path `"$data`"" { New-Item -ItemType Directory -Force -Path $data | Out-Null }
    Invoke-Step "Remove-Item -Recurse -Force `"$data\*`"" { Get-ChildItem -LiteralPath $data -Force | Remove-Item -Recurse -Force }
    foreach ($f in $sample) {
        Invoke-Step "Copy-Item -Recurse `"$($f.FullName)`" `"$data`"" { Copy-Item -Recurse -LiteralPath $f.FullName -Destination $data }
    }
    Invoke-Step "Copy-Item -Recurse `"$real\*`" `"$data`"" { Copy-Item -Recurse -Path (Join-Path $real '*') -Destination $data }
    # Present once the drive_short_v3 fixture exists (a data dir with one session); skipped otherwise.
    $drive = Join-Path (Join-Path $fx 'generated') 'drive_short_v3'
    if (Test-Path -LiteralPath $drive -PathType Container) {
        Invoke-Step "Copy-Item -Recurse `"$drive\*`" `"$data`"" { Copy-Item -Recurse -Path (Join-Path $drive '*') -Destination $data }
    }
    Invoke-Start
}

function Invoke-Dev {
    $url = "http://localhost:$DevPort"
    if ($DryRun) {
        Invoke-Docker ($ComposeDev + @('up', '-d', 'backend-dev', 'web-dev'))
        Write-Output "Dry run: nothing started. The dev server would run at $url"
        return
    }
    Assert-Docker
    New-Folders
    if (-not (Get-DockerText ($ComposeDev + @('ps', '-q', 'web-dev')))) {
        Assert-Port $Port 'set RDE_PORT to another port, for example $env:RDE_PORT=8081; ./run.ps1 dev'
        Assert-Port $DevPort 'stop the program that uses it (the Vite dev server needs it)'
    }
    & docker @($ComposeDev + @('up', '-d', 'backend-dev', 'web-dev'))
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Output "Rover Data Explorer (dev mode) is starting at $url"
    Write-Output 'The first start installs packages and compiles the server, which takes a few minutes; follow it with ./run.ps1 logs dev'
    Write-Output "Sessions are read from $($env:RDE_DATA_DIR). Stop it with ./run.ps1 stop"
    Open-Browser $url
}

function Invoke-Stop {
    if ($DryRun) {
        Invoke-Docker ($Compose + @('down'))
        Invoke-Docker ($ComposeDev + @('rm', '-sf', 'backend-dev', 'web-dev'))
        return
    }
    Assert-Docker
    & docker @($Compose + @('down'))
    & docker @($ComposeDev + @('rm', '-sf', 'backend-dev', 'web-dev'))
}

function Invoke-Logs {
    if (-not $DryRun) { Assert-Docker }
    if ($Extra -eq 'dev') {
        Invoke-Docker ($ComposeDev + @('logs', '-f', 'backend-dev', 'web-dev'))
    } else {
        Invoke-Docker ($Compose + @('logs', '-f'))
    }
}

Set-Location $Root
switch ($Verb) {
    'start' { Invoke-Start }
    'demo' { Invoke-Demo }
    'dev' { Invoke-Dev }
    'stop' { Invoke-Stop }
    'logs' { Invoke-Logs }
    { $_ -in '-h', '--help', 'help' } { Write-Usage }
    default { Write-Usage; exit 1 }
}
