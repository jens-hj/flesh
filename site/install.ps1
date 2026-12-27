# FLESH One-Line Installer (Windows 10/11 x86_64)
# Usage:
#   irm https://flesh.sh/install.ps1 | iex
#   $env:FLESH_PAIR_URI = 'flesh-pair://v1/...'; irm https://flesh.sh/install.ps1 | iex
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Update | -Reinstall | -Uninstall] [-Yes]
#       [-Version 0.1.3] [-PairUri 'flesh-pair://v1/...'] [-Server <url>] [-Port 8787]
# Environment: FLESH_VERSION, FLESH_NONINTERACTIVE=1, FLESH_PAIR_URI, FLESH_REPO, FLESH_HOME, FLESH_PORT
# Runs on Windows PowerShell 5.1 and PowerShell 7. Keep this file ASCII: 5.1 misreads UTF-8 without a BOM.
[CmdletBinding()]
param(
    [Parameter(Position = 0)][string]$PairUri = '',
    [string]$Version = '',
    [string]$Server = '',
    [string]$Port = '',
    [switch]$Update,
    [switch]$Reinstall,
    [switch]$Uninstall,
    [switch]$Yes
)

# Under `irm | iex` this file runs in the caller's own session, so everything lives in a child scope
# and nothing outside the -File path at the bottom may call `exit` (it would close the terminal).
$fleshInstall = {
    param($PairUri, $Version, $Server, $Port, $Update, $Reinstall, $Uninstall, $Yes)

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'

    function Write-Step([string]$Message) { Write-Host '==> ' -ForegroundColor White -NoNewline; Write-Host $Message }
    function Write-Note([string]$Message) { Write-Host "    $Message" -ForegroundColor Gray }
    function Write-Warn([string]$Message) { Write-Host 'warn: ' -ForegroundColor Yellow -NoNewline; Write-Host $Message }

    function Get-Setting([string]$Value, [string]$Name, [string]$Default) {
        if (-not [string]::IsNullOrWhiteSpace($Value)) { return $Value.Trim() }
        $fromEnv = [Environment]::GetEnvironmentVariable($Name)
        if (-not [string]::IsNullOrWhiteSpace($fromEnv)) { return $fromEnv.Trim() }
        return $Default
    }

    if ($env:OS -ne 'Windows_NT') {
        throw 'This installer is for Windows. On macOS or Linux run: curl -fsSL https://flesh.sh/install.sh | sh'
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'FLESH requires 64-bit Windows 10 or 11.' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $repo = Get-Setting '' 'FLESH_REPO' 'jens-hj/flesh'
    $fleshHome = Get-Setting '' 'FLESH_HOME' (Join-Path $HOME '.flesh')
    $portNumber = Get-Setting $Port 'FLESH_PORT' '8787'
    $pair = Get-Setting $PairUri 'FLESH_PAIR_URI' ''
    $ver = (Get-Setting $Version 'FLESH_VERSION' '') -replace '^v', ''
    $noPrompt = $Yes -or $Update -or $Reinstall -or $Uninstall -or $env:FLESH_NONINTERACTIVE -eq '1'

    if (@($Update, $Reinstall, $Uninstall | Where-Object { $_ }).Count -gt 1) {
        throw 'Use only one of -Update, -Reinstall and -Uninstall.'
    }
    if ($portNumber -notmatch '^\d{1,5}$') { throw "Invalid port: $portNumber" }
    if ($pair -and $pair -notmatch '^flesh-pair://v1/[^\s"'']+$') { throw "Invalid pairing URI (expected flesh-pair://v1/...)" }
    if ($Server -and $Server -notmatch '^https?://[^\s"'']+$') { throw "Invalid server URL: $Server" }

    $binDir = Join-Path $fleshHome 'bin'
    $libDir = Join-Path $fleshHome 'lib'
    $cli = Join-Path $libDir 'flesh.ps1'
    $versionFile = Join-Path $fleshHome '.version'
    $configDir = Join-Path $HOME '.config\flesh'
    $cacheDir = Join-Path $HOME '.cache\flesh'
    $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    $menuShortcut = Join-Path $programs 'FLESH.lnk'
    $startupShortcut = Join-Path $programs 'Startup\FLESH Daemon.lnk'
    $powerShellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $daemonUrl = "http://127.0.0.1:$portNumber"

    function Test-CanPrompt {
        return -not $noPrompt -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
    }

    function Test-DaemonHealth {
        try {
            $null = Invoke-WebRequest -UseBasicParsing -Uri "$daemonUrl/api/health" -TimeoutSec 2
            return $true
        } catch {
            return $false
        }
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

    # Antivirus scanners briefly lock freshly written or just-stopped executables.
    function Invoke-WithRetry([scriptblock]$Action) {
        for ($attempt = 1; ; $attempt++) {
            try {
                & $Action
                return
            } catch {
                if ($attempt -ge 6) { throw }
                Start-Sleep -Milliseconds 500
            }
        }
    }

    # Adds or removes one directory in the user PATH. Works on the raw registry value because
    # [Environment]::GetEnvironmentVariable expands %VARS%, and writing that back would
    # permanently flatten the user's other entries.
    function Set-UserPathEntry([string]$Directory, [bool]$Present) {
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        try {
            $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
            if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }
            $entries = @($raw -split ';' | Where-Object { $_ })
            $others = @($entries | Where-Object {
                    [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ine $Directory.TrimEnd('\')
                })
            if (($others.Count -lt $entries.Count) -eq $Present) { return }
            if ($Present) { $others += $Directory }
            $key.SetValue('Path', ($others -join ';'), $kind)
        } finally {
            $key.Close()
        }
        # Setting any user variable broadcasts WM_SETTINGCHANGE, so new terminals see the change.
        [Environment]::SetEnvironmentVariable('FLESH_PATH_REFRESH', '1', 'User')
        [Environment]::SetEnvironmentVariable('FLESH_PATH_REFRESH', $null, 'User')
    }

    function New-Shortcut([string]$Path, [string]$Target, [string]$Arguments, [string]$Description, [int]$WindowStyle) {
        $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path)
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($Path)
        $shortcut.TargetPath = $Target
        $shortcut.Arguments = $Arguments
        $shortcut.WorkingDirectory = $HOME
        $shortcut.Description = $Description
        $shortcut.WindowStyle = $WindowStyle
        $shortcut.Save()
    }

    # Runs the installed CLI in its own process, with this install's home and port.
    function Invoke-FleshCli([string[]]$Arguments) {
        $saved = @{}
        foreach ($name in @('FLESH_HOME', 'FLESH_PORT', 'FLESH_SERVER_URL')) {
            $saved[$name] = [Environment]::GetEnvironmentVariable($name)
        }
        try {
            $env:FLESH_HOME = $fleshHome
            $env:FLESH_PORT = $portNumber
            $env:FLESH_SERVER_URL = $daemonUrl
            & $powerShellExe -NoProfile -ExecutionPolicy Bypass -File $cli @Arguments | Out-Null
            return $LASTEXITCODE -eq 0
        } finally {
            foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
        }
    }

    function Invoke-Uninstall([bool]$AskAboutConfig) {
        # FLESH_HOME is user-supplied, so prove it is a FLESH install before deleting it recursively.
        $full = [IO.Path]::GetFullPath($fleshHome).TrimEnd('\', '/')
        $userHome = [IO.Path]::GetFullPath($HOME).TrimEnd('\', '/')
        $present = Test-Path -LiteralPath $full
        $isInstall = (Test-Path -LiteralPath $versionFile) -or (Test-Path -LiteralPath (Join-Path $binDir 'flesh-daemon.exe'))
        if ("$userHome\".StartsWith("$full\", [StringComparison]::OrdinalIgnoreCase) -or ($present -and -not $isInstall)) {
            throw "Refusing to delete $full - it does not look like a FLESH install."
        }

        Write-Step 'Uninstalling FLESH...'
        Stop-FleshProcess 'flesh-desktop'
        Stop-FleshProcess 'flesh-daemon'
        foreach ($shortcut in @($menuShortcut, $startupShortcut)) {
            Remove-Item -LiteralPath $shortcut -Force -ErrorAction SilentlyContinue
        }
        try {
            Set-UserPathEntry $binDir $false
        } catch {
            Write-Warn "Could not update your user PATH: $($_.Exception.Message)"
        }
        if ($present) { Invoke-WithRetry { Remove-Item -LiteralPath $full -Recurse -Force } }

        if ($AskAboutConfig -and (Test-Path -LiteralPath $configDir)) {
            $answer = Read-Host "Also delete saved config, projects & Ed25519 mesh keys in ${configDir}? [y/N]"
            if ($answer -match '^\s*y(es)?\s*$') {
                foreach ($directory in @($configDir, $cacheDir)) {
                    if (Test-Path -LiteralPath $directory) { Remove-Item -LiteralPath $directory -Recurse -Force }
                }
                Write-Step "Removed $configDir and $cacheDir."
                Write-Step 'FLESH uninstalled.'
                return
            }
        }
        Write-Note "Kept $configDir (projects, settings, and Ed25519 keys preserved)."
        Write-Step 'FLESH uninstalled.'
    }

    if ($Uninstall) {
        Invoke-Uninstall $false
        return
    }

    # -----------------------------------------------------------------------
    # Detect an existing install (full or partial) before downloading
    # -----------------------------------------------------------------------
    $parts = @(
        @{ Name = 'Daemon bin:'; Path = (Join-Path $binDir 'flesh-daemon.exe') }
        @{ Name = 'CLI:       '; Path = (Join-Path $binDir 'flesh.cmd') }
        @{ Name = 'Start Menu:'; Path = $menuShortcut }
        @{ Name = 'Startup:   '; Path = $startupShortcut }
    )
    $found = @($parts | Where-Object { Test-Path -LiteralPath $_.Path })
    $isPartial = $found.Count -gt 0 -and $found.Count -lt $parts.Count
    $installedVer = ''
    if (Test-Path -LiteralPath $versionFile) {
        $installedVer = [IO.File]::ReadAllText($versionFile).Trim() -replace '^v', ''
    }

    if (-not $ver) {
        Write-Step "Resolving latest FLESH release from github.com/$repo..."
        try {
            $latest = (Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$repo/releases/latest").tag_name
        } catch {
            throw "Could not determine the latest release for $repo ($($_.Exception.Message)). Check https://github.com/$repo/releases"
        }
        $ver = "$latest" -replace '^v', ''
    }
    if ($ver -notmatch '^\d+\.\d+\.\d+([-+.][0-9A-Za-z.-]+)?$') { throw "Invalid release version: '$ver'" }
    $tag = "v$ver"

    $action = 'install'
    if ($found.Count -gt 0) {
        $isUpdate = $installedVer -and $installedVer -ne $ver
        Write-Host ''
        if ($isPartial) {
            Write-Step 'Partial FLESH installation detected:'
        } elseif ($isUpdate) {
            Write-Step "FLESH v$installedVer is already installed (update available: v$installedVer -> $tag):"
        } elseif ($installedVer) {
            Write-Step "FLESH v$installedVer is already installed (matches target $tag):"
        } else {
            Write-Step "Existing FLESH installation detected (target: $tag):"
        }
        foreach ($part in $parts) {
            $state = '[missing]'
            if (Test-Path -LiteralPath $part.Path) { $state = '[present]' }
            Write-Note "$state $($part.Name)  $($part.Path)"
        }
        if (Test-DaemonHealth) { Write-Note "[active]  Daemon:      $daemonUrl is currently running" }
        if (Test-Path -LiteralPath $configDir) { Write-Note "[kept]    Config/mesh: $configDir (preserved on update/reinstall)" }
        Write-Host ''

        if ($Update) {
            $action = 'update'
        } elseif ($Reinstall) {
            $action = 'reinstall'
        } elseif (Test-CanPrompt) {
            $choices = @()
            if ($isUpdate) {
                $choices += @{ Action = 'update'; Label = "Update FLESH v$installedVer -> $tag (Recommended, keeps config & mesh)" }
                $choices += @{ Action = 'reinstall'; Label = "Clean reinstall $tag (keeps config & mesh)" }
            } elseif ($isPartial) {
                $choices += @{ Action = 'reinstall'; Label = "Repair / complete installation with $tag (Recommended, keeps config & mesh)" }
            } else {
                $choices += @{ Action = 'reinstall'; Label = "Reinstall $tag (Recommended, keeps config & mesh)" }
            }
            $choices += @{ Action = 'uninstall'; Label = 'Uninstall FLESH' }
            $choices += @{ Action = 'cancel'; Label = 'Cancel' }

            Write-Host 'What would you like to do?'
            for ($i = 0; $i -lt $choices.Count; $i++) { Write-Host "  $($i + 1)) $($choices[$i].Label)" }
            $answer = "$(Read-Host "Choose [1-$($choices.Count)] (default 1)")".Trim()
            if ($answer -eq '') { $answer = '1' }
            if ($answer -eq 'q') { $answer = "$($choices.Count)" }
            if ($answer -notmatch '^\d$' -or [int]$answer -lt 1 -or [int]$answer -gt $choices.Count) {
                throw "Invalid selection: $answer"
            }
            $action = $choices[[int]$answer - 1].Action
            if ($action -eq 'cancel') {
                Write-Step 'Cancelled - no changes made.'
                return
            }
            if ($action -eq 'uninstall') {
                Invoke-Uninstall $true
                return
            }
            Write-Host ''
        } elseif ($isUpdate) {
            $action = 'update'
            Write-Step "Non-interactive mode: updating FLESH v$installedVer -> $tag..."
        } else {
            $action = 'reinstall'
            Write-Step "Non-interactive mode: reinstalling / repairing FLESH $tag..."
        }
    }

    # -----------------------------------------------------------------------
    # Download and verify. Nothing installed is touched until this succeeds.
    # -----------------------------------------------------------------------
    $archive = "flesh-$ver-windows-x86_64.zip"
    $baseUrl = "https://github.com/$repo/releases/download/$tag"
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('flesh-install-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $temp
    try {
        $archivePath = Join-Path $temp $archive
        $sumsPath = Join-Path $temp 'SHA256SUMS.txt'
        Write-Step "Downloading FLESH $tag (windows-x86_64)..."
        foreach ($download in @(@($archive, $archivePath), @('SHA256SUMS.txt', $sumsPath))) {
            try {
                Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$($download[0])" -OutFile $download[1]
            } catch {
                throw "Failed to download $baseUrl/$($download[0]) ($($_.Exception.Message)). See https://github.com/$repo/releases for releases with a Windows build."
            }
        }

        Write-Step 'Verifying SHA-256 checksum...'
        $pattern = '^([0-9A-Fa-f]{64}) [ *]' + [regex]::Escape($archive) + '$'
        $expected = @([IO.File]::ReadAllLines($sumsPath) | Where-Object { $_ -match $pattern } | ForEach-Object { $_.Substring(0, 64) })
        if ($expected.Count -ne 1) { throw "Checksum entry missing for $archive" }
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash
        if ($actual -ine $expected[0]) { throw "SHA-256 mismatch for $archive (expected $($expected[0]), got $actual)" }

        $extract = Join-Path $temp 'extract'
        # Expand-Archive ignores this scope's $ProgressPreference and floods the terminal.
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $extract)
        foreach ($required in @('bin\flesh-daemon.exe', 'bin\flesh.ps1', 'bin\flesh.cmd', 'web\index.html', 'fonts', 'icon.svg')) {
            if (-not (Test-Path -LiteralPath (Join-Path $extract $required))) { throw "$archive is incomplete: $required is missing" }
        }

        # -------------------------------------------------------------------
        # Install
        # -------------------------------------------------------------------
        Stop-FleshProcess 'flesh-desktop'
        Stop-FleshProcess 'flesh-daemon'

        Write-Step "Installing FLESH into $fleshHome..."
        foreach ($directory in @($binDir, $libDir, $configDir, $cacheDir)) {
            $null = New-Item -ItemType Directory -Force -Path $directory
        }
        foreach ($name in @('web', 'fonts')) {
            $target = Join-Path $fleshHome $name
            Invoke-WithRetry {
                if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
                Copy-Item -LiteralPath (Join-Path $extract $name) -Destination $target -Recurse
            }
        }
        Copy-Item -LiteralPath (Join-Path $extract 'icon.svg') -Destination $fleshHome -Force
        foreach ($name in @('flesh-daemon.exe', 'flesh-desktop.exe', 'flesh.cmd')) {
            $source = Join-Path $extract "bin\$name"
            $target = Join-Path $binDir $name
            if (Test-Path -LiteralPath $source) {
                Invoke-WithRetry { Copy-Item -LiteralPath $source -Destination $target -Force }
            } elseif (Test-Path -LiteralPath $target) {
                Remove-Item -LiteralPath $target -Force
            }
        }
        # flesh.ps1 goes in lib\, not bin\: PowerShell prefers a .ps1 on PATH over a .cmd, and the default
        # execution policy would then block `flesh`. flesh.cmd runs it with a per-process bypass instead.
        Copy-Item -LiteralPath (Join-Path $extract 'bin\flesh.ps1') -Destination $cli -Force
        [IO.File]::WriteAllText($versionFile, "$ver`n")
    } finally {
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    }

    if ($Server) {
        [IO.File]::WriteAllText((Join-Path $configDir 'desktop.json'), (ConvertTo-Json -InputObject @{ server_url = $Server } -Compress) + "`n")
    }

    try {
        Set-UserPathEntry $binDir $true
    } catch {
        Write-Warn "Could not add $binDir to your user PATH: $($_.Exception.Message)"
    }
    if (@($env:PATH -split ';' | Where-Object { $_.TrimEnd('\') -ieq $binDir.TrimEnd('\') }).Count -eq 0) {
        $env:PATH = "$($env:PATH.TrimEnd(';'));$binDir"
    }

    $desktopExe = Join-Path $binDir 'flesh-desktop.exe'
    $launchTarget = $desktopExe
    if (-not (Test-Path -LiteralPath $desktopExe)) { $launchTarget = Join-Path $binDir 'flesh.cmd' }
    # A shortcut cannot carry environment variables, so the login command sets this install's home and port.
    $startCommand = "`$env:FLESH_HOME = '{0}'; `$env:FLESH_PORT = '{1}'; & '{2}' daemon start" -f `
        $fleshHome.Replace("'", "''"), $portNumber, $cli.Replace("'", "''")
    try {
        New-Shortcut $menuShortcut $launchTarget '' 'FLESH - Dynamic Multi-Device Agent Orchestrator' 1
        New-Shortcut $startupShortcut $powerShellExe `
            "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command `"$startCommand`"" 'Start the FLESH daemon at login' 7
        Write-Step 'Added FLESH to the Start Menu and the daemon to login startup'
    } catch {
        Write-Warn "Could not create shortcuts: $($_.Exception.Message)"
    }

    Write-Step 'Starting flesh-daemon...'
    $online = Invoke-FleshCli @('daemon', 'start')
    if (-not $online) { Write-Warn "flesh-daemon is not responding at $daemonUrl - check $(Join-Path $cacheDir 'daemon.log')" }

    if ($pair) {
        Write-Step 'Joining FLESH Ed25519 mesh cluster...'
        if ($online -and (Invoke-FleshCli @('join', $pair))) {
            Write-Step 'Linked cleanly into cluster!'
            # The invite is single-use, so do not leave it behind for the next run in this session.
            Remove-Item Env:\FLESH_PAIR_URI -ErrorAction SilentlyContinue
        } else {
            Write-Warn "Mesh join deferred - run: flesh join '$pair'"
        }
    }

    Write-Host ''
    switch ($action) {
        'update' { Write-Step "FLESH updated to $tag!" }
        'reinstall' { Write-Step "FLESH $tag reinstalled!" }
        default { Write-Step "FLESH $tag installed!" }
    }
    Write-Host "  Launch:   flesh           (or open FLESH from the Start Menu)"
    Write-Host "  Status:   flesh status    (daemon: $daemonUrl)"
    Write-Host "  Update:   flesh update"
    Write-Host "  Pair:     flesh invite  |  flesh join 'flesh-pair://v1/...'"
    if (Get-Command tailscale -ErrorAction SilentlyContinue) {
        Write-Host "  Tailnet:  tailscale serve --bg --https=$portNumber $daemonUrl"
    }
    if ($action -ne 'update') { Write-Host "  Note:     other terminals that are already open need a restart to find 'flesh'" }
}

try {
    & $fleshInstall $PairUri $Version $Server $Port $Update $Reinstall $Uninstall $Yes
} catch {
    if (-not $PSCommandPath) { throw "FLESH installer: $($_.Exception.Message)" }
    Write-Host 'error: ' -ForegroundColor Red -NoNewline
    Write-Host $_.Exception.Message
    exit 1
}
