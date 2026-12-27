# FLESH CLI for Windows - launch the native app, manage the local daemon, and pair Ed25519 mesh nodes.
# Runs on Windows PowerShell 5.1 and PowerShell 7. Keep this file ASCII: 5.1 misreads UTF-8 without a BOM.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Get-EnvOr([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ([string]::IsNullOrWhiteSpace($value)) { return $Default }
    return $value.Trim()
}

$FleshHome = Get-EnvOr 'FLESH_HOME' (Join-Path $HOME '.flesh')
$FleshPort = Get-EnvOr 'FLESH_PORT' '8787'
$LocalUrl = "http://127.0.0.1:$FleshPort"
$FleshUrl = (Get-EnvOr 'FLESH_SERVER_URL' $LocalUrl).TrimEnd('/')
$FleshRepo = Get-EnvOr 'FLESH_REPO' 'jens-hj/flesh'
$FleshInstallUrl = Get-EnvOr 'FLESH_INSTALL_URL' 'https://flesh.sh/install.ps1'
$ConfigDir = Join-Path $HOME '.config\flesh'
$CacheDir = Join-Path $HOME '.cache\flesh'
$LogFile = Join-Path $CacheDir 'daemon.log'
$PowerShellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Stop-WithError([string]$Message, [int]$Code = 1) {
    [Console]::Error.WriteLine("error: $Message")
    exit $Code
}

function Test-LocalUrl([string]$Url) {
    return $Url -match '^http://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$'
}

function Test-Health([string]$Url) {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 2
        return $true
    } catch {
        return $false
    }
}

# Returns the owner credential for $FleshUrl. Never falls back to another origin's credential.
function Get-OwnerAuthorization {
    if ($FleshUrl -match '^http://(127\.0\.0\.1|localhost):(\d+)$' -and $Matches[2] -in @('8787', $FleshPort)) {
        $path = Join-Path $ConfigDir 'mesh\owner.header'
    } elseif ($FleshUrl -match '^https://([A-Za-z0-9.:-]+)$') {
        # ':' would name an NTFS alternate data stream, so host:8787 is stored as host_8787.header.
        $path = Join-Path $ConfigDir ('owners\' + $Matches[1].Replace(':', '_') + '.header')
    } else {
        throw "No owner credential for $FleshUrl"
    }
    if (-not (Test-Path -LiteralPath $path)) { throw "Owner credential not found at $path" }
    $value = ([IO.File]::ReadAllText($path).Trim() -replace '^Authorization:\s*', '')
    if ($value -notmatch '^Bearer \S+$') { throw "Owner credential at $path is malformed" }
    return $value
}

# Calls the daemon as its owner and returns the raw response body.
function Invoke-OwnerApi([string]$Method, [string]$Path, $Body = $null) {
    $request = @{
        UseBasicParsing    = $true
        Method             = $Method
        Uri                = "$FleshUrl$Path"
        Headers            = @{ Authorization = (Get-OwnerAuthorization) }
        MaximumRedirection = 0
        TimeoutSec         = 60
    }
    if ($null -ne $Body) {
        $request.ContentType = 'application/json'
        $request.Body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Body -Compress))
    }
    $content = (Invoke-WebRequest @request).Content
    if ($content -is [byte[]]) { $content = [Text.Encoding]::UTF8.GetString($content) }
    return $content
}

function Find-FirstFile([string[]]$Candidates) {
    foreach ($path in $Candidates) {
        if ($path -and (Test-Path -LiteralPath $path)) { return $path }
    }
    return $null
}

function Find-DesktopBin {
    return Find-FirstFile @($env:FLESH_DESKTOP_BIN, (Join-Path $FleshHome 'bin\flesh-desktop.exe'))
}

# FLESH stores its config under %HOME%, which Windows does not define by default.
function Invoke-WithHome([scriptblock]$Action) {
    $previous = $env:HOME
    $env:HOME = $HOME
    try { & $Action } finally { $env:HOME = $previous }
}

function ConvertTo-NativeArgument([string]$Value) {
    if ($Value -and $Value -notmatch '[\s"]') { return $Value }
    return '"' + (($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

function Start-Daemon {
    if (Test-Health $LocalUrl) {
        Write-Output "flesh-daemon already running at $LocalUrl"
        return
    }
    if ($FleshPort -notmatch '^\d{1,5}$') { throw "Invalid FLESH_PORT: $FleshPort" }
    $daemon = Find-FirstFile @($env:FLESH_DAEMON_BIN, (Join-Path $FleshHome 'bin\flesh-daemon.exe'))
    if (-not $daemon) { throw 'flesh-daemon.exe not found. Re-run: irm https://flesh.sh/install.ps1 | iex' }
    $web = Find-FirstFile @($env:FLESH_WEB_ROOT, (Join-Path $FleshHome 'web'))
    if (-not $web) { throw 'Missing installed web assets. Set FLESH_WEB_ROOT.' }
    $null = New-Item -ItemType Directory -Force -Path $CacheDir

    # cmd.exe merges stdout and stderr into one log. Start-Process cannot, and its redirection
    # would also let the daemon inherit this terminal's handles.
    $command = '/d /s /c ""{0}" --port {1} --web-root "{2}" >"{3}" 2>&1 <nul"' -f $daemon, $FleshPort, $web, $LogFile
    Invoke-WithHome {
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList $command `
            -WindowStyle Hidden -WorkingDirectory $HOME
    }

    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        if (Test-Health $LocalUrl) {
            Write-Output "flesh-daemon online at $LocalUrl"
            return
        }
        Start-Sleep -Milliseconds 150
    }
    throw "flesh-daemon did not come online within 15s. Check $LogFile"
}

function Stop-FleshProcess([string]$Name) {
    $running = @(Get-Process -Name $Name -ErrorAction SilentlyContinue)
    if (-not $running) { return }
    if (@($running | Where-Object { $_.CloseMainWindow() })) {
        $running | Wait-Process -Timeout 3 -ErrorAction SilentlyContinue
    }
    Get-Process -Name $Name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-Process -Name $Name -ErrorAction SilentlyContinue | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue
    if (Get-Process -Name $Name -ErrorAction SilentlyContinue) {
        throw "$Name is still running. Close it (it may belong to another user or run elevated) and try again."
    }
}

function Show-Status {
    if (-not (Test-Health $FleshUrl)) {
        Write-Output "Status: OFFLINE ($FleshUrl)"
        exit 1
    }
    Write-Output "Status: ONLINE ($FleshUrl)"
    try {
        Write-Output "Mesh:   $(Invoke-OwnerApi 'GET' '/api/mesh/status')"
    } catch {
        [Console]::Error.WriteLine("Mesh:   unavailable ($($_.Exception.Message))")
    }
}

function Show-Usage {
    Write-Output @'
FLESH - Dynamic Multi-Device A2UI Agent Orchestrator

Usage:
  flesh [path | flesh-pair://v1/...]   Launch the native FLESH desktop app
  flesh --server <url>                 Connect the app to a remote FLESH daemon
  flesh daemon start|stop|restart|status|logs
                                       Manage the local flesh-daemon
  flesh invite                         Mint a single-use Ed25519 flesh-pair:// URI
  flesh join <flesh-pair://v1/...>     Link this machine to an existing FLESH cluster
  flesh status                         Show daemon & Ed25519 mesh status
  flesh update [--check|--force|--version <v>]
                                       Self-update FLESH to the latest (or pinned) release
  flesh version                        Show installed FLESH version
  flesh uninstall                      Remove FLESH binaries, shortcuts, and PATH entry
'@
}

function Get-InstalledVersion {
    $file = Join-Path $FleshHome '.version'
    if (-not (Test-Path -LiteralPath $file)) { return '' }
    return ([IO.File]::ReadAllText($file).Trim() -replace '^v', '')
}

function Update-Flesh([string[]]$Options) {
    $usage = 'Usage: flesh update [--check] [--force] [--version <ver>]'
    $check = $false
    $force = $false
    $target = ''
    for ($i = 0; $i -lt $Options.Count; $i++) {
        switch -Regex ($Options[$i]) {
            '^--check$' { $check = $true; break }
            '^(-f|--force|--reinstall)$' { $force = $true; break }
            '^--version$' {
                $i++
                if ($i -ge $Options.Count) { Stop-WithError '--version requires a release version (e.g. 0.1.3)' 2 }
                $target = $Options[$i]
                break
            }
            '^(-h|--help)$' { Write-Output $usage; return }
            '^v?\d' { $target = $Options[$i]; break }
            default { Stop-WithError "Unknown update option: $($Options[$i])`n$usage" 2 }
        }
    }

    if (-not $target) {
        try {
            $target = (Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$FleshRepo/releases/latest").tag_name
        } catch {
            throw "Could not resolve the latest FLESH release from github.com/${FleshRepo}: $($_.Exception.Message)"
        }
    }
    $target = "$target" -replace '^v', ''
    if ($target -notmatch '^\d+\.\d+\.\d+([-+.][0-9A-Za-z.-]+)?$') { Stop-WithError "Invalid release version: '$target'" 2 }

    $current = Get-InstalledVersion
    if ($current -eq $target -and -not $force) {
        if ($check) {
            Write-Output "FLESH v$current is up to date."
        } else {
            Write-Output "FLESH v$current is already up to date. (Run 'flesh update --force' to reinstall.)"
        }
        return
    }
    if ($check) {
        if ($current -eq $target) {
            Write-Output "FLESH v$current is up to date."
        } elseif ($current) {
            Write-Output "Update available: FLESH v$current -> v$target (run 'flesh update')"
        } else {
            Write-Output "Latest release: FLESH v$target (run 'flesh update' to install)"
        }
        return
    }

    if ($current -eq $target) {
        Write-Output "Reinstalling FLESH v$target..."
    } elseif ($current) {
        Write-Output "Updating FLESH v$current -> v$target..."
    } else {
        Write-Output "Installing FLESH v$target..."
    }
    $action = '-Update'
    if ($current -eq $target) { $action = '-Reinstall' }

    $installer = Join-Path ([IO.Path]::GetTempPath()) ('flesh-update-' + [Guid]::NewGuid().ToString('N') + '.ps1')
    try {
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $FleshInstallUrl -OutFile $installer
        } catch {
            throw "Failed to download installer from ${FleshInstallUrl}: $($_.Exception.Message)"
        }
        & $PowerShellExe -NoProfile -ExecutionPolicy Bypass -File $installer $action -Version $target -Port $FleshPort | Out-Host
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
    }
}

# Edits the raw registry value: [Environment]::GetEnvironmentVariable expands %VARS%, and writing
# that back would permanently flatten the user's other PATH entries.
function Remove-UserPathEntry([string]$Directory) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    try {
        $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $kept = @($raw -split ';' | Where-Object {
                [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ine $Directory.TrimEnd('\')
            }) -join ';'
        if ($kept -ceq $raw) { return }
        $key.SetValue('Path', $kept, $key.GetValueKind('Path'))
    } finally {
        $key.Close()
    }
    # Setting any user variable broadcasts WM_SETTINGCHANGE, so new terminals see the change.
    [Environment]::SetEnvironmentVariable('FLESH_PATH_REFRESH', '1', 'User')
    [Environment]::SetEnvironmentVariable('FLESH_PATH_REFRESH', $null, 'User')
}

# FLESH_HOME is user-supplied, so prove it is a FLESH install before deleting it recursively.
function Assert-RemovableHome {
    $full = [IO.Path]::GetFullPath($FleshHome).TrimEnd('\', '/')
    $userHome = [IO.Path]::GetFullPath($HOME).TrimEnd('\', '/')
    $isInstall = (Test-Path -LiteralPath (Join-Path $full '.version')) -or
        (Test-Path -LiteralPath (Join-Path $full 'bin\flesh-daemon.exe'))
    if (-not $isInstall -or "$userHome\".StartsWith("$full\", [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing to delete $full - it does not look like a FLESH install."
    }
}

function Uninstall-Flesh {
    $present = Test-Path -LiteralPath $FleshHome
    if ($present) { Assert-RemovableHome }
    Stop-FleshProcess 'flesh-desktop'
    Stop-FleshProcess 'flesh-daemon'

    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    foreach ($shortcut in @('FLESH.lnk', 'Startup\FLESH Daemon.lnk')) {
        Remove-Item -LiteralPath (Join-Path $programs $shortcut) -Force -ErrorAction SilentlyContinue
    }
    try {
        Remove-UserPathEntry (Join-Path $FleshHome 'bin')
    } catch {
        [Console]::Error.WriteLine("warn: could not update your user PATH: $($_.Exception.Message)")
    }

    if ($present) {
        Set-Location -LiteralPath $HOME
        $wrapper = Join-Path $FleshHome 'bin\flesh.cmd'
        if ($env:FLESH_CMD_WRAPPER -and $env:FLESH_CMD_WRAPPER -ieq $wrapper) {
            # cmd.exe is still reading flesh.cmd, so remove everything else now and the wrapper once it exits.
            Get-ChildItem -LiteralPath $FleshHome -Force | Where-Object { $_.Name -ne 'bin' } | Remove-Item -Recurse -Force
            Get-ChildItem -LiteralPath (Join-Path $FleshHome 'bin') -Force | Where-Object { $_.Name -ne 'flesh.cmd' } |
                Remove-Item -Recurse -Force
            $cleanup = '/d /s /c "ping -n 3 127.0.0.1 >nul & del /q "{0}" & rd "{1}" & rd "{2}""' -f `
                $wrapper, (Join-Path $FleshHome 'bin'), $FleshHome
            Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList $cleanup `
                -WindowStyle Hidden -WorkingDirectory $env:SystemRoot
        } else {
            Remove-Item -LiteralPath $FleshHome -Recurse -Force
        }
    }
    Write-Output "FLESH uninstalled cleanly. (Config in $ConfigDir preserved.)"
}

function Start-App([string[]]$Arguments) {
    $server = ''
    $launch = @()
    for ($i = 0; $i -lt $Arguments.Count; $i++) {
        $argument = $Arguments[$i]
        if ($argument -eq '--server') {
            $i++
            if ($i -ge $Arguments.Count) { Stop-WithError 'Usage: flesh --server <url>' 2 }
            $server = $Arguments[$i].TrimEnd('/')
            $launch += @('--server', $server)
        } elseif ($argument -match '^(flesh-pair://|-)') {
            $launch += $argument
        } else {
            # The daemon has its own working directory, so only absolute paths mean the same thing to it.
            if (-not (Test-Path -LiteralPath $argument)) { Stop-WithError "Unknown command or path: $argument (see 'flesh help')" 2 }
            $launch += (Resolve-Path -LiteralPath $argument).ProviderPath
        }
    }
    if ($server) { $script:FleshUrl = $server }
    if ($FleshUrl -notmatch '^https?://[^\s"]+$') { Stop-WithError "Invalid server URL: $FleshUrl" 2 }
    if (Test-LocalUrl $FleshUrl) { $null = Start-Daemon }

    $desktop = Find-DesktopBin
    if ($desktop) {
        $process = @{ FilePath = $desktop; WorkingDirectory = $HOME }
        if ($launch) { $process.ArgumentList = (@($launch | ForEach-Object { ConvertTo-NativeArgument $_ }) -join ' ') }
        Invoke-WithHome { Start-Process @process }
        return
    }

    # No native app: hand the pairing URI or project to the daemon, then open its web UI.
    for ($i = 0; $i -lt $launch.Count; $i++) {
        if ($launch[$i] -eq '--server') { $i++; continue }
        try {
            if ($launch[$i] -like 'flesh-pair://*') {
                $null = Invoke-OwnerApi 'POST' '/api/mesh/join' @{ uri = $launch[$i] }
            } elseif ($launch[$i] -notlike '-*') {
                $null = Invoke-OwnerApi 'POST' '/api/projects/open' @{ path = $launch[$i] }
            }
        } catch {
            [Console]::Error.WriteLine("warn: $($_.Exception.Message)")
        }
    }
    Start-Process $FleshUrl
}

$command = ''
$rest = @()
if ($args.Count -gt 0) { $command = [string]$args[0] }
if ($args.Count -gt 1) { $rest = @($args[1..($args.Count - 1)] | ForEach-Object { [string]$_ }) }

try {
    switch ($command) {
        { $_ -in @('-h', '--help', 'help') } { Show-Usage; break }
        'daemon' {
            $sub = 'status'
            if ($rest.Count -gt 0) { $sub = $rest[0] }
            switch ($sub) {
                'start' { Start-Daemon }
                'stop' { Stop-FleshProcess 'flesh-daemon'; Write-Output 'flesh-daemon stopped' }
                'restart' { Stop-FleshProcess 'flesh-daemon'; Start-Daemon }
                'status' { Show-Status }
                'logs' {
                    if (-not (Test-Path -LiteralPath $LogFile)) { throw "No daemon log yet at $LogFile" }
                    Get-Content -LiteralPath $LogFile -Tail 80 -Wait
                }
                default { Stop-WithError "Unknown daemon command: $sub" 2 }
            }
            break
        }
        'status' { Show-Status; break }
        'invite' {
            if (Test-LocalUrl $FleshUrl) { $null = Start-Daemon }
            Write-Output (Invoke-OwnerApi 'POST' '/api/mesh/invite')
            break
        }
        'join' {
            if ($rest.Count -eq 0 -or $rest[0] -notlike 'flesh-pair://*') {
                Stop-WithError "Usage: flesh join 'flesh-pair://v1/...'" 2
            }
            if (Test-LocalUrl $FleshUrl) { $null = Start-Daemon }
            Write-Output (Invoke-OwnerApi 'POST' '/api/mesh/join' @{ uri = $rest[0] })
            break
        }
        { $_ -in @('version', '-v', '--version') } {
            $installed = Get-InstalledVersion
            if ($installed) { Write-Output "flesh v$installed" } else { Write-Output 'flesh (dev / unknown version)' }
            break
        }
        { $_ -in @('update', 'upgrade') } { Update-Flesh $rest; break }
        'uninstall' { Uninstall-Flesh; break }
        default { Start-App @($args | ForEach-Object { [string]$_ }) }
    }
} catch {
    Stop-WithError $_.Exception.Message
}
exit 0
