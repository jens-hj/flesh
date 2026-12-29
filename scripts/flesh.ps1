# FLESH CLI for Windows - launch the native app, manage the local daemon, and pair Ed25519 mesh nodes.
# Every command accepts --dry-run (or -DryRun, -n), before or after the command name: it prints what
# would happen and changes nothing.
# Runs on Windows PowerShell 5.1 and PowerShell 7. Keep this file ASCII: 5.1 misreads UTF-8 without a BOM.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Get-EnvOr([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ([string]::IsNullOrWhiteSpace($value)) { return $Default }
    return $value.Trim()
}

# Windows runs the command directly. Keep its own switches and exit code.
if ($args.Count -gt 0 -and $args[0] -eq 'heavy') {
    $i = 1
    if ($args[$i] -eq '--gb') { $i += 2 }
    if ($args[$i] -eq '--') { $i++ }
    if ($i -ge $args.Count) { throw 'usage: flesh heavy [--gb N] -- command' }
    $program = $args[$i]
    $rest = @($args | Select-Object -Skip ($i + 1))
    & $program @rest
    exit $LASTEXITCODE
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


# Take --dry-run out of the arguments, wherever it was written.
$DryRun = $env:FLESH_DRY_RUN -eq '1'
$CliArgs = @()
foreach ($argument in $args) {
    if ([string]$argument -in @('--dry-run', '-DryRun', '--DryRun', '-dry-run', '-n')) { $DryRun = $true } else { $CliArgs += [string]$argument }
}

# >>> FLESH terminal identity (keep identical in scripts/flesh.ps1 and site/install.ps1)
# Colour, glyphs, and animation appear only on a console, and never with NO_COLOR or TERM=dumb.
# Glyphs are built from code points because this file must stay ASCII. No $script: variables here:
# under `irm | iex` they would leak into the caller's session.
$NoGore = $false
if ($env:FLESH_NO_GORE -match '^(1|true|yes)$') {
    $NoGore = $true
} elseif ($env:FLESH_NO_GORE -notmatch '^(0|false|no)$') {
    try {
        $settingsText = [IO.File]::ReadAllText((Join-Path $HOME '.config\flesh\settings.json'))
        $NoGore = $settingsText -match '"no_gore"\s*:\s*true'
    } catch { }
}

$IsConsole = $false
try { $IsConsole = -not [Console]::IsOutputRedirected } catch { }
$UseColor = $IsConsole -and -not $env:NO_COLOR -and $env:TERM -ne 'dumb' -and [bool]$Host.UI.SupportsVirtualTerminal
$TrueColor = $env:COLORTERM -match 'truecolor|24bit' -or [bool]$env:WT_SESSION -or `
    ($env:OS -eq 'Windows_NT' -and [Environment]::OSVersion.Version.Build -ge 15063)
# The classic console fonts have no Braille or geometric extras, so they get CP437 look-alikes.
$RichGlyphs = [bool]$env:WT_SESSION -or [bool]$env:TERM_PROGRAM -or $env:OS -ne 'Windows_NT'

function Get-Tone([int]$Layer, [string]$Rgb, [int]$Index) {
    if (-not $UseColor) { return '' }
    if ($TrueColor) { return "$([char]27)[$Layer;2;${Rgb}m" }
    return "$([char]27)[$Layer;5;${Index}m"
}

$C = @{ Reset = ''; Bold = '' }
if ($UseColor) { $C.Reset = "$([char]27)[0m"; $C.Bold = "$([char]27)[1m" }
if ($NoGore) {
    $C.Hot = Get-Tone 38 '96;165;250' 75
    $C.Blood = Get-Tone 38 '59;130;246' 69
    $C.Vein = Get-Tone 38 '29;78;216' 26
    $C.Clot = Get-Tone 38 '23;37;84' 17
    $C.Pale = Get-Tone 38 '191;219;254' 153
    $C.OnVein = (Get-Tone 48 '29;78;216' 26) + (Get-Tone 38 '239;232;223' 254)
} else {
    $C.Hot = Get-Tone 38 '224;58;82' 197
    $C.Blood = Get-Tone 38 '196;44;68' 161
    $C.Vein = Get-Tone 38 '142;20;40' 88
    $C.Clot = Get-Tone 38 '90;13;24' 52
    $C.Pale = Get-Tone 38 '214;145;155' 174
    $C.OnVein = (Get-Tone 48 '142;20;40' 88) + (Get-Tone 38 '239;232;223' 254)
}
$LightBg = $false
if ($env:COLORFGBG -match ';(7|15)$') {
    $LightBg = $true
} elseif ($IsConsole) {
    try {
        if ([string]$Host.UI.RawUI.BackgroundColor -in @('White', 'Gray', 'Yellow', 'Cyan')) { $LightBg = $true }
    } catch { }
}
if ($LightBg) {
    $C.Bone = Get-Tone 38 '42;32;30' 235
    $C.Ash = Get-Tone 38 '110;98;94' 242
} else {
    $C.Bone = Get-Tone 38 '239;232;223' 254
    $C.Ash = Get-Tone 38 '154;142;138' 245
}
$C.Ok = Get-Tone 38 '92;184;138' 72
$C.Amber = Get-Tone 38 '214;158;80' 179

# Turns '25C6 2713' into text. Keeps the glyph tables readable in an ASCII file.
function ConvertFrom-Codes([string]$Codes) {
    return -join @($Codes -split ' ' | ForEach-Object { [char][Convert]::ToInt32($_, 16) })
}

$G = @{ Step = '*'; Ok = '+'; Sub = '>'; Err = 'x'; Keep = '-'; Spin = @('|', '/', '-', '\'); Full = '#'; Edge = '='; Void = '.'; Frame = 0 }
if ($IsConsole) {
    $G.Full = ConvertFrom-Codes '2593'
    $G.Edge = ConvertFrom-Codes '2592'
    $G.Void = ConvertFrom-Codes 'B7'
    if ($RichGlyphs) {
        $G.Step = ConvertFrom-Codes '25C6'
        $G.Ok = ConvertFrom-Codes '2713'
        $G.Sub = ConvertFrom-Codes '25B8'
        $G.Err = ConvertFrom-Codes '2715'
        $G.Keep = ConvertFrom-Codes '25C7'
        $G.Spin = @('280B', '2819', '2839', '2838', '283C', '2834', '2826', '2827', '2807', '280F' | ForEach-Object { ConvertFrom-Codes $_ })
    } else {
        $G.Step = ConvertFrom-Codes '2666'
        $G.Ok = ConvertFrom-Codes '221A'
        $G.Sub = ConvertFrom-Codes '25BA'
        $G.Err = ConvertFrom-Codes 'D7'
        $G.Keep = ConvertFrom-Codes '25CA'
    }
}

function Select-Gore([string]$Visceral, [string]$Plain) {
    if ($NoGore) { return $Plain }
    return $Visceral
}

function Write-Step([string]$Message) { Write-Host "$($C.Hot)$($G.Step)$($C.Reset) $Message" }
function Write-Good([string]$Message) { Write-Host "$($C.Ok)$($G.Ok)$($C.Reset) $Message" }
function Write-Note([string]$Message) { Write-Host "  $($C.Ash)$($G.Sub) $Message$($C.Reset)" }
function Write-More([string]$Message) { Write-Host "                $($C.Ash)$Message$($C.Reset)" }
function Write-Warn([string]$Message) { Write-Host "$($C.Amber)warn:$($C.Reset) $Message" }

function Format-Pill([string]$Name) {
    $tone = $C.Bold + $C.Bone
    switch -Regex ($Name) {
        '^(ONLINE|DONE)$' { $tone = $C.Bold + $C.Ok }
        '^(OFFLINE|KEPT|SKIPPED)$' { $tone = $C.Ash }
        '^(DRY-RUN|PURGE)$' { $tone = $C.Bold + $C.OnVein }
        '^(REMOVED?|MISSING)$' { $tone = $C.Bold + $C.Hot }
        '^RUN$' { $tone = $C.Pale }
    }
    return "$($tone)[$Name]$($C.Reset)"
}

# One line of a plan or a removal report.
function Write-Item([string]$Name, [string]$Message) {
    $mark = $C.Hot + $G.Sub
    if ($Name -in @('KEPT', 'SKIPPED')) { $mark = $C.Ash + $G.Keep }
    Write-Host "  $mark$($C.Reset) $(Format-Pill $Name)$(' ' * [Math]::Max(1, 10 - $Name.Length))$Message"
}
function Write-Would([string]$Message) { Write-Item 'RUN' $Message }

# Current console width in columns, honouring $env:COLUMNS override first.
function Get-TermCols {
    if ($env:COLUMNS -match '^\d+$' -and [int]$env:COLUMNS -gt 0) { return [int]$env:COLUMNS }
    try {
        $w = $Host.UI.RawUI.WindowSize.Width
        if ($w -gt 0) { return [int]$w }
    } catch { }
    return 80
}

# Bayer-dithered divider that bleeds out from arterial to ash (fits narrow consoles without wrapping).
function Write-Dither {
    $width = 80
    if ($IsConsole) { $width = Get-TermCols }
    if ($width -ge 66) {
        $runs = @(@('Vein', '.:'), @('Blood', '=#'), @('Hot', '#####'), @('Blood', '#=##=#'), @('Vein', '==:==:'), @('Clot', ':.::.:'), @('Ash', '..:...'))
    } elseif ($width -ge 54) {
        $runs = @(@('Vein', '.:'), @('Blood', '=#'), @('Hot', '#####'), @('Blood', '#=##=#'), @('Vein', '==:==:'), @('Clot', ':.::.:'))
    } elseif ($width -ge 40) {
        $runs = @(@('Vein', '.:'), @('Blood', '=#'), @('Hot', '#####'), @('Blood', '#=#='), @('Vein', '=:=:'), @('Ash', '.:.'))
    } else {
        $runs = @(@('Vein', '.:'), @('Blood', '=#'), @('Hot', '###'), @('Blood', '#='), @('Vein', '=:'), @('Ash', '.:.'))
    }
    $line = ''
    foreach ($run in $runs) {
        $cells = $run[1]
        if ($IsConsole) {
            $cells = $cells.Replace('.', [string][char]0xB7).Replace(':', [string][char]0x2591).Replace('=', [string][char]0x2592).Replace('#', [string][char]0x2593)
        }
        $line += $C[$run[0]] + (($cells.ToCharArray() -join ' ') + ' ')
    }
    Write-Host ($line.TrimEnd() + $C.Reset)
}

# Renders pairs of ASCII palette rows ('.' = empty, '0'..'c' = palette index) into half-block lines.
# Keeps this file pure ASCII while rendering truecolor, 256-colour, and monochrome half-blocks cleanly.
function Format-HalfBlockRows([string[]]$Grid, [hashtable]$Fg, [hashtable]$Bg, [bool]$PadRight) {
    $upper = [string][char]0x2580
    $lower = [string][char]0x2584
    $full = [string][char]0x2588
    $reset = $C.Reset
    $lines = @()
    for ($r = 0; $r -lt $Grid.Count; $r += 2) {
        $top = $Grid[$r]
        $bot = $Grid[$r + 1]
        $end = $top.Length
        if (-not $PadRight) {
            while ($end -gt 0 -and ($top[$end - 1] -eq '.' -or (-not $UseColor -and $top[$end - 1] -eq 'c')) -and ($bot[$end - 1] -eq '.' -or (-not $UseColor -and $bot[$end - 1] -eq 'c'))) { $end-- }
        }
        $sb = New-Object System.Text.StringBuilder
        $curFg = ''
        $curBg = ''
        for ($x = 0; $x -lt $end; $x++) {
            $t = [string]$top[$x]
            $b = [string]$bot[$x]
            if (-not $UseColor) {
                $tOn = $t -ne '.' -and $t -ne 'c'
                $bOn = $b -ne '.' -and $b -ne 'c'
                if ($tOn -and $bOn) { $null = $sb.Append($full) }
                elseif ($tOn) { $null = $sb.Append($upper) }
                elseif ($bOn) { $null = $sb.Append($lower) }
                else { $null = $sb.Append(' ') }
                continue
            }
            if ($t -eq '.' -and $b -eq '.') {
                if ($curBg) { $null = $sb.Append($reset); $curFg = ''; $curBg = '' }
                $null = $sb.Append(' ')
            } elseif ($t -ne '.' -and $b -eq '.') {
                if ($curBg) { $null = $sb.Append($reset); $curFg = ''; $curBg = '' }
                if ($curFg -ne $t) { $null = $sb.Append($Fg[$t]); $curFg = $t }
                $null = $sb.Append($upper)
            } elseif ($t -eq '.' -and $b -ne '.') {
                if ($curBg) { $null = $sb.Append($reset); $curFg = ''; $curBg = '' }
                if ($curFg -ne $b) { $null = $sb.Append($Fg[$b]); $curFg = $b }
                $null = $sb.Append($lower)
            } elseif ($t -eq $b) {
                if ($curBg) { $null = $sb.Append($reset); $curFg = ''; $curBg = '' }
                if ($curFg -ne $t) { $null = $sb.Append($Fg[$t]); $curFg = $t }
                $null = $sb.Append($full)
            } else {
                if ($curFg -eq $b -and $curBg -eq $t) {
                    $null = $sb.Append($lower)
                } else {
                    if ($curFg -ne $t) { $null = $sb.Append($Fg[$t]); $curFg = $t }
                    if ($curBg -ne $b) { $null = $sb.Append($Bg[$b]); $curBg = $b }
                    $null = $sb.Append($upper)
                }
            }
        }
        if ($curFg -or $curBg) { $null = $sb.Append($reset) }
        $lines += $sb.ToString()
    }
    return $lines
}

# Official 14x14 Wet Pool / Bone Ribbing emblem and wide Syne ExtraBold FLESH wordmark on a console,
# one plain line when redirected, and width-aware scaling so narrow consoles never wrap.
function Write-Banner([string]$Tagline, [string]$Detail) {
    if ($IsConsole) {
        $cols = Get-TermCols
        if ($cols -lt 42) {
            Write-Host "$($C.Bold)$($C.Bone)FLESH$($C.Reset)  $($C.Ash)$Detail$($C.Reset)"
            Write-Host $Tagline
            Write-Dither
            return
        }
        $specs = if ($NoGore -and $LightBg) {
            @{
                '0' = @('17;24;39', 234);    '1' = @('201;215;247', 189); '2' = @('91;127;201', 68)
                '3' = @('142;174;243', 111); '4' = @('142;166;234', 110); '5' = @('37;99;235', 26)
                '6' = @('29;78;216', 26);    '7' = @('100;116;139', 243); '8' = @('30;58;138', 18)
                '9' = @('23;37;84', 17);     'a' = @('147;161;198', 110)
                'b' = @('17;24;39', 234);    'c' = @('59;130;246', 69)
            }
        } elseif ($NoGore) {
            @{
                '0' = @('240;244;248', 255); '1' = @('23;41;70', 17);     '2' = @('147;197;253', 117)
                '3' = @('36;73;133', 24);    '4' = @('25;56;123', 18);    '5' = @('59;130;246', 69)
                '6' = @('37;99;235', 26);    '7' = @('148;163;184', 247); '8' = @('30;58;138', 18)
                '9' = @('19;33;74', 17);     'a' = @('21;35;74', 17)
                'b' = @('240;244;248', 255); 'c' = @('29;78;216', 26)
            }
        } elseif ($LightBg) {
            @{
                '0' = @('30;25;27', 234);    '1' = @('232;195;194', 224); '2' = @('143;87;96', 95)
                '3' = @('215;138;146', 174); '4' = @('202;138;144', 174); '5' = @('196;39;64', 161)
                '6' = @('155;27;48', 124);   '7' = @('102;91;88', 241);   '8' = @('110;18;34', 88)
                '9' = @('71;9;21', 52);      'a' = @('183;138;141', 138)
                'b' = @('30;25;27', 234);    'c' = @('196;39;64', 161)
            }
        } else {
            @{
                '0' = @('239;232;223', 254); '1' = @('55;16;23', 52);     '2' = @('214;145;155', 174)
                '3' = @('112;24;38', 88);    '4' = @('82;23;33', 52);     '5' = @('212;38;65', 161)
                '6' = @('158;38;56', 124);   '7' = @('162;150;146', 247); '8' = @('94;18;32', 52)
                '9' = @('59;10;19', 234);    'a' = @('49;14;21', 234)
                'b' = @('239;232;223', 254); 'c' = @('142;26;45', 88)
            }
        }
        $fg = @{}; $bg = @{}
        if ($UseColor) {
            foreach ($k in $specs.Keys) {
                $fg[$k] = Get-Tone 38 $specs[$k][0] $specs[$k][1]
                $bg[$k] = Get-Tone 48 $specs[$k][0] $specs[$k][1]
            }
        }
        if ($UseColor) {
            $emblemGrid = @(
                '...........0...'
                '........000....'
                '......0000..1..'
                '.....002...0...'
                '...3002..00..4.'
                '..1.00..002.5..'
                '..5600.002.6..3'
                '.45552700552561'
                '.85266555880556'
                '.65588998885558'
                '..6555866555684'
                '..40255566889.5'
                '...86889898.1..'
                '..1..3...a.....'
            )
        } else {
            $emblemGrid = @(
                '...........0...'
                '........000....'
                '......0000.....'
                '.....002...0...'
                '....002..00....'
                '....00..002.5..'
                '..5600.002.6...'
                '..5552.0055256.'
                '..5266555..0556'
                '.655.......555.'
                '..6555.665556..'
                '...0255566....5'
                '....6..........'
                '...............'
            )
        }
        $wideGrid = @(
            '.........................................................'
            'bbbbbbbbbb..bbb.......bbbbbbbbbb....bbbbbb....bbb.....bbb'
            'bbbbbbbbbb..bbb.......bbbbbbbbbb..bbbbbbbbbb..bbb.....bbb'
            'bbbccccccc..bbb.......bbbccccccc..bbbccccccc..bbbbbbbbbbb'
            'bbbbbbbbb...bbb.......bbbbbbbbb...cbbbbbbbb...bbbbbbbbbbb'
            'bbbbbbbbb...bbb.......bbbcccccc....ccccccbbb..bbbcccccbbb'
            'bbbcccccc...bbbbbbbb..bbbbbbbbbb..bbbbbbbbbb..bbb.....bbb'
            'bbb.........bbbbbbbb..bbbbbbbbbb..ccbbbbbbcc..bbb.....bbb'
            'ccc.........cccccccc..cccccccccc....cccccc....ccc.....ccc'
            '.........................................................'
        )
        $compactGrid = @(
            '.......................................'
            'bbbbbbb.bb.....bbbbbbb..bbbbb..bb....bb'
            'bbccccc.bb.....bbccccc.bbcccc..bb....bb'
            'bbbbbb..bb.....bbbbbb..cbbbbb..bbbbbbbb'
            'bbcccc..bb.....bbcccc...ccccbb.bbccccbb'
            'bb......bbbbbb.bbbbbbb..bbbbbc.bb....bb'
            'cc......cccccc.ccccccc..ccccc..cc....cc'
            '.......................................'
        )
        $emblem = Format-HalfBlockRows $emblemGrid $fg $bg $true
        Write-Host ''
        if ($cols -ge 76) {
            $word = Format-HalfBlockRows $wideGrid $fg $bg $false
            Write-Host "$($emblem[0])   $($word[0])"
            Write-Host "$($emblem[1])   $($word[1])"
            Write-Host "$($emblem[2])   $($word[2])"
            Write-Host "$($emblem[3])   $($word[3])"
            if ($word[4]) { Write-Host "$($emblem[4])   $($word[4])" } else { Write-Host $emblem[4] }
            Write-Host "$($emblem[5])   $Tagline"
            Write-Host "$($emblem[6])   $($C.Ash)$Detail$($C.Reset)"
        } elseif ($cols -ge 58) {
            $word = Format-HalfBlockRows $compactGrid $fg $bg $false
            Write-Host $emblem[0]
            Write-Host "$($emblem[1])  $($word[0])"
            Write-Host "$($emblem[2])  $($word[1])"
            Write-Host "$($emblem[3])  $($word[2])"
            if ($word[3]) { Write-Host "$($emblem[4])  $($word[3])" } else { Write-Host $emblem[4] }
            Write-Host "$($emblem[5])  $Tagline"
            Write-Host "$($emblem[6])  $($C.Ash)$Detail$($C.Reset)"
        } else {
            $word = Format-HalfBlockRows $compactGrid $fg $bg $false
            Write-Host " $($word[0])"
            Write-Host " $($word[1])"
            Write-Host " $($word[2])"
            if ($word[3]) { Write-Host " $($word[3])" }
            Write-Host " $Tagline"
            Write-Host " $($C.Ash)$Detail$($C.Reset)"
        }
        Write-Host ''
    } else {
        Write-Host "FLESH  $Tagline ($Detail)"
    }
    Write-Dither
}

# Draws one spinner frame, with a filling bar when the total size is known.
function Write-SpinFrame([string]$Message, [long]$Have = 0, [long]$Total = 0) {
    if (-not $UseColor) { return }
    $bar = ''
    if ($Total -gt 0) {
        $percent = [int][Math]::Min(100, [Math]::Floor($Have * 100 / $Total))
        $filled = [int][Math]::Floor($percent * 24 / 100)
        $bar = "  $($C.Hot)$($G.Full * $filled)"
        if ($filled -lt 24) { $bar += "$($C.Vein)$($G.Edge)$($C.Ash)$($G.Void * (23 - $filled))" }
        $bar += "$($C.Reset) $percent%"
    }
    $frame = $G.Spin[$G.Frame++ % $G.Spin.Count]
    Write-Host "`r$([char]27)[K$([char]27)[?25l$($C.Hot)$frame$($C.Reset) $Message$bar" -NoNewline
}
function Clear-Spin {
    if ($UseColor) { Write-Host "`r$([char]27)[K$([char]27)[?25h" -NoNewline }
}

function Write-DryHeader([string]$What) {
    Write-Host "$(Format-Pill 'DRY-RUN') Plan for: $($C.Bold)$What$($C.Reset)"
    Write-Note 'Preview only. Nothing is downloaded, written, stopped, or removed.'
}
function Write-DryFooter {
    Write-Host "$(Format-Pill 'DRY-RUN') $(Select-Gore 'No blood spilled: nothing was changed.' 'Nothing was changed.') Run again without --dry-run to do it."
}

# The pairing token is a secret, so plans show only the host and fingerprint.
function Get-PairTarget([string]$Uri) { return ($Uri -replace '^flesh-pair://v1/', '').Split('/')[0] }
function Get-PairRedacted([string]$Uri) {
    $parts = ($Uri -replace '^flesh-pair://v1/', '').Split('/')
    if ($parts.Count -ge 3) { return "flesh-pair://v1/$($parts[0])/$($parts[1])/<token hidden>" }
    return "flesh-pair://v1/$($parts[0])"
}
# <<< FLESH terminal identity

function Stop-WithError([string]$Message, [int]$Code = 1) {
    Clear-Spin
    if ($UseColor -and -not [Console]::IsErrorRedirected) {
        [Console]::Error.WriteLine("$($C.Hot)error:$($C.Reset) $Message")
    } else {
        [Console]::Error.WriteLine("error: $Message")
    }
    exit $Code
}

function Test-LocalUrl([string]$Url) {
    return $Url -match '^http://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$'
}

function Get-DaemonVersion([string]$Url, [string]$Installed) {
    try {
        $health = Invoke-RestMethod -UseBasicParsing -MaximumRedirection 0 -Uri "$Url/api/health" -TimeoutSec 2
    } catch { return '' }
    $running = [string]$health.daemon_version
    if ($Installed -and $running -and $Installed -cne $running) {
        [Console]::Error.WriteLine("warn: FLESH v$Installed is installed, but flesh-daemon v$running is running at $Url.")
    }
    if ($health.ok -eq $false) { return '' }
    return $running
}

function Test-Health([string]$Url) {
    try {
        $null = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 2
        return $true
    } catch {
        return $false
    }
}

# Read-only commands run normally under --dry-run and say so. Goes to stderr so piped output stays clean.
function Write-ReadOnlyNote {
    if ($DryRun) { [Console]::Error.WriteLine('[DRY-RUN] read-only, no changes') }
}

# Where the owner credential for $FleshUrl lives. Never falls back to another origin's credential.
function Get-OwnerHeaderPath {
    if ($FleshUrl -match '^http://(127\.0\.0\.1|localhost):(\d+)$' -and $Matches[2] -in @('8787', $FleshPort)) {
        return Join-Path $ConfigDir 'mesh\owner.header'
    } elseif ($FleshUrl -match '^https://([A-Za-z0-9.:-]+)$') {
        # ':' would name an NTFS alternate data stream, so host:8787 is stored as host_8787.header.
        return Join-Path $ConfigDir ('owners\' + $Matches[1].Replace(':', '_') + '.header')
    }
    throw "No owner credential for $FleshUrl"
}

function Get-OwnerAuthorization {
    $path = Get-OwnerHeaderPath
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

# Mirrors Start-Daemon without starting anything.
function Write-StartPlan([switch]$AssumeStopped) {
    if (-not $AssumeStopped -and (Test-Health $LocalUrl)) {
        Write-Item 'SKIPPED' "flesh-daemon is already running at $LocalUrl"
        return
    }
    $daemon = Find-FirstFile @($env:FLESH_DAEMON_BIN, (Join-Path $FleshHome 'bin\flesh-daemon.exe'))
    $web = Find-FirstFile @($env:FLESH_WEB_ROOT, (Join-Path $FleshHome 'web'))
    if (-not $daemon) {
        Write-Item 'SKIPPED' 'flesh-daemon.exe is not installed: this command would fail'
        return
    }
    if (-not $web) {
        Write-Item 'SKIPPED' 'web assets are missing (set FLESH_WEB_ROOT): this command would fail'
        return
    }
    Write-Would "`"$daemon`" --port $FleshPort --web-root `"$web`" (hidden, log: $LogFile)"
    Write-Would "wait up to 15s for GET $LocalUrl/api/health"
}

function Write-StopPlan([string]$Name) {
    $running = @(Get-Process -Name $Name -ErrorAction SilentlyContinue)
    if ($running) {
        Write-Would "Stop-Process $Name (running now: pid $(@($running | ForEach-Object { $_.Id }) -join ' '))"
    } else {
        Write-Would "Stop-Process $Name (not running now)"
    }
}

function Start-Daemon([switch]$Quiet) {
    if (Test-Health $LocalUrl) {
        if (-not $Quiet) { Write-Good "flesh-daemon already running at $LocalUrl" }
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
        Write-SpinFrame (Select-Gore 'Waking the heart (flesh-daemon)' 'Starting flesh-daemon')
        if (Test-Health $LocalUrl) {
            Clear-Spin
            if (-not $Quiet) { Write-Good "flesh-daemon online at $LocalUrl$(Select-Gore ' and beating' '')" }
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

# Framed dashboard. Rows are @(label, value) with ASCII values, so the frame can fit the widest one.
function Write-Card($Rows) {
    $width = 52
    foreach ($row in $Rows) { $width = [Math]::Max($width, $row[1].Length + 11) }
    $rule = [string][char]0x2500 * ($width + 2)
    $side = [string][char]0x2502
    Write-Host "$($C.Vein)$([char]0x250C)$rule$([char]0x2510)$($C.Reset)"
    foreach ($row in $Rows) {
        $value = $row[1]
        $padding = ' ' * ($width - 11 - $value.Length)
        if ($value -match '^\[(ONLINE|OFFLINE)\](.*)$') { $value = (Format-Pill $Matches[1]) + $Matches[2] }
        Write-Host "$($C.Vein)$side$($C.Reset) $($C.Ash)$($row[0].PadRight(11))$($C.Reset)$value$padding $($C.Vein)$side$($C.Reset)"
    }
    Write-Host "$($C.Vein)$([char]0x2514)$rule$([char]0x2518)$($C.Reset)"
}

function Show-Status {
    Write-ReadOnlyNote
    $installed = Get-InstalledVersion
    $up = Test-Health $FleshUrl
    if ($up) { $null = Get-DaemonVersion $FleshUrl $installed }
    $mesh = ''
    $meshError = ''
    if ($up) {
        try { $mesh = Invoke-OwnerApi 'GET' '/api/mesh/status' } catch { $meshError = $_.Exception.Message }
    }

    # Redirected output keeps the stable line format that scripts already read.
    if (-not $IsConsole) {
        if (-not $up) {
            Write-Output "Status: OFFLINE ($FleshUrl)"
            exit 1
        }
        Write-Output "Status: ONLINE ($FleshUrl)"
        if ($mesh) { Write-Output "Mesh:   $mesh" } else { [Console]::Error.WriteLine("Mesh:   unavailable ($meshError)") }
        return
    }

    $label = 'dev build'
    if ($installed) { $label = "v$installed" }
    Write-Banner 'Agent orchestrator' $label
    $rows = @(, @('Version', $label))
    if ($up) {
        $rows += , @('Daemon', "[ONLINE] $FleshUrl")
        $snapshot = $null
        try { if ($mesh) { $snapshot = $mesh | ConvertFrom-Json } } catch { $meshError = 'unreadable reply' }
        if ($snapshot) {
            $endpoint = [string]$snapshot.local.endpoint
            if ($endpoint -match '^https://[^/]*\.ts\.net') {
                $rows += , @('Tailscale', $endpoint)
            } elseif ($endpoint) {
                $rows += , @('Endpoint', $endpoint)
            }
            $peers = @($snapshot.peers | Where-Object { $_ -and -not $_.is_local })
            if ($peers.Count -eq 0) {
                $rows += , @('Mesh', 'no linked machines (flesh invite)')
            } else {
                $warm = @($peers | Where-Object { $_.status -ne 'offline' })
                $rows += , @('Mesh', "$($warm.Count) of $($peers.Count) linked machines online")
            }
        } else {
            $rows += , @('Mesh', 'unavailable (no owner access to this daemon)')
        }
    } else {
        $rows += , @('Daemon', "[OFFLINE] $FleshUrl")
    }
    Write-Card $rows
    if (-not $up) {
        Write-Note "$(Select-Gore 'No pulse. ' '')Start it with: flesh daemon start"
        exit 1
    }
}

function Show-Usage {
    $label = 'dev build'
    if ($installed) { $label = "v$installed" }
    Write-Banner 'Dynamic multi-device agent orchestrator' $label
    $groups = @(
        @('Open',
            @('flesh [path | flesh-pair://v1/...]', 'Launch the native FLESH desktop app'),
            @('flesh --server <url>', 'Connect the app to a remote FLESH daemon')),
        @('Daemon',
            @('flesh status', 'Show daemon and Ed25519 mesh status'),
            @('flesh daemon start|stop|restart', 'Control the local flesh-daemon'),
            @('flesh daemon status|logs', 'Inspect the local flesh-daemon')),
        @('Mesh',
            @('flesh invite', 'Mint a single-use Ed25519 flesh-pair:// URI'),
            @('flesh join <flesh-pair://v1/...>', 'Link this machine to a FLESH cluster')),
        @('Install',
            @('flesh update [--check] [--force]', 'Update to the latest release'),
            @('flesh update --version <v>', 'Install one specific release'),
            @('flesh version', 'Show the installed version'),
            @('flesh uninstall [--yes]', 'Remove FLESH, keep projects and settings'),
            @('flesh uninstall --purge [--yes]', 'Remove FLESH and all of its data')),
        @('Any command',
            @('-n, --dry-run', 'Show what it would do, change nothing'))
    )
    foreach ($group in $groups) {
        Write-Host ''
        Write-Host "$($C.Bold)$($C.Hot)$($group[0])$($C.Reset)"
        foreach ($line in $group[1..($group.Count - 1)]) {
            Write-Host "  $($C.Bone)$($line[0].PadRight(37))$($C.Reset) $($line[1])"
        }
    }
    Write-Host ''
    Write-Host "$($C.Ash)Set FLESH_NO_GORE=1 for the blue theme, NO_COLOR=1 for plain text.$($C.Reset)"
}

function Get-InstalledVersion {
    $file = Join-Path $FleshHome '.version'
    if (Test-Path -LiteralPath "$file.pending") { $file = "$file.pending" }
    if (-not (Test-Path -LiteralPath $file)) { return '' }
    return ([IO.File]::ReadAllText($file).Trim() -replace '^v', '')
}

# Downloads the installer and hands over to it. The child gets this console, so its menus and
# animation work; redirected output is passed through as text instead.
function Invoke-Installer([string[]]$Flags) {
    $installer = Join-Path ([IO.Path]::GetTempPath()) ('flesh-installer-' + [Guid]::NewGuid().ToString('N') + '.ps1')
    try {
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $FleshInstallUrl -OutFile $installer
        } catch {
            throw "Failed to download installer from ${FleshInstallUrl} (nothing was changed): $($_.Exception.Message)"
        }
        if ($DryRun) {
            # Never pass -DryRun to an installer too old to honour it.
            if ([IO.File]::ReadAllText($installer) -notmatch 'FLESH_DRY_RUN') {
                throw "The installer at $FleshInstallUrl does not support --dry-run (nothing was changed)."
            }
            $Flags += '-DryRun'
        }
        # This process must not hold the install folder open while it is replaced or deleted.
        Set-Location -LiteralPath $HOME
        [Environment]::CurrentDirectory = $HOME
        $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $installer) + $Flags
        if ($IsConsole) {
            $line = @($arguments | ForEach-Object { ConvertTo-NativeArgument $_ }) -join ' '
            $child = Start-Process -FilePath $PowerShellExe -ArgumentList $line -NoNewWindow -PassThru
            $null = $child.Handle # Without this, Windows PowerShell 5.1 loses the exit code.
            $child.WaitForExit()
            $code = $child.ExitCode
        } else {
            & $PowerShellExe @arguments | Out-Host
            $code = $LASTEXITCODE
        }
        if ($code -ne 0) { exit $code }
    } finally {
        Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-ManagedUpdate([string]$Current, [string]$Target) {
    if ($Target -notmatch '^\d+\.\d+\.\d+$' -or !$Current -or [version]$Target -le [version]$Current) {
        throw 'Managed updates require a newer stable release.'
    }
    if ($DryRun) { Write-Output "Snapshot, install and verify v$Target"; return }
    $backup = Join-Path $FleshHome ('.rollback.' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $backup
    $assets = @('bin','lib','web','fonts','icon.svg','.version','.version.pending')
    foreach ($asset in $assets) {
        $path = Join-Path $FleshHome $asset
        if (Test-Path -LiteralPath $path) { Copy-Item -LiteralPath $path -Destination $backup -Recurse -Force }
    }
    try {
        & $PowerShellExe -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath update --version $Target
        if ($LASTEXITCODE -ne 0) { throw 'Installed update failed' }
        for ($i=0; $i -lt 20; $i++) {
            try { $health = Invoke-RestMethod -UseBasicParsing -TimeoutSec 2 -Uri "$LocalUrl/api/health" } catch { $health = $null }
            if ($health.daemon_version -eq $Target) {
                Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
                return
            }
            Start-Sleep -Seconds 1
        }
        throw 'Daemon did not report the expected release'
    } catch {
        Stop-FleshProcess 'flesh-daemon'
        foreach ($asset in $assets) {
            $saved = Join-Path $backup $asset
            $path = Join-Path $FleshHome $asset
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
            if (Test-Path -LiteralPath $saved) { Copy-Item -LiteralPath $saved -Destination $FleshHome -Recurse -Force }
        }
        Start-Daemon
        throw "Update failed. Restored $Current from $backup"
    }
}

function Update-Flesh([string[]]$Options) {
    $managed = $false
    $usage = 'Usage: flesh update [--check] [--force] [--version <ver>] [--dry-run]'
    $check = $false
    $force = $false
    $target = ''
    for ($i = 0; $i -lt $Options.Count; $i++) {
        switch -Regex ($Options[$i]) {
            '^--managed$' {
                $managed = $true
                $env:FLESH_REPO = $null
                $env:FLESH_INSTALL_URL = $null
                $FleshRepo = 'jens-hj/flesh'
                $FleshInstallUrl = 'https://flesh.sh/install.ps1'
                break
            }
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

    if ($check) { Write-ReadOnlyNote }
    $current = Get-InstalledVersion
    $running = Get-DaemonVersion $LocalUrl $current
    if ($current -eq $target -and ($check -or -not $force)) {
        if ($running -cne $target) {
            throw "FLESH v$target is installed but not running. Run: flesh daemon restart"
        }
        if ($check) {
            Write-Good "FLESH v$current is up to date."
        } elseif ($DryRun) {
            Write-Host "$(Format-Pill 'DRY-RUN') FLESH v$current is already the latest release: flesh update would change nothing."
            Write-Note 'To preview a reinstall: flesh update --force --dry-run'
        } else {
            Write-Good "FLESH v$current is already up to date. (Run 'flesh update --force' to reinstall.)"
        }
        return
    }
    if ($check) {
        if ($current) {
            Write-Step "Update available: FLESH v$current -> v$target (run 'flesh update')"
        } else {
            Write-Step "Latest release: FLESH v$target (run 'flesh update' to install)"
        }
        return
    }

    if (-not $DryRun) {
        if ($current -eq $target) {
            Write-Step "Reinstalling FLESH v$target..."
        } elseif ($current) {
            Write-Step "Updating FLESH v$current -> v$target..."
        } else {
            Write-Step "Installing FLESH v$target..."
        }
    }
    if ($managed) { Invoke-ManagedUpdate $current $target; return }
    $action = '-Update'
    if ($current -eq $target) { $action = '-Reinstall' }
    Invoke-Installer @($action, '-Version', $target, '-Port', $FleshPort)
}

# The installer owns the removal checklist and the prompts. User data is kept unless --purge is passed.
function Uninstall-Flesh([string[]]$Options) {
    $usage = 'Usage: flesh uninstall [--purge] [--yes] [--keep-config] [--dry-run]'
    $flags = @('-Uninstall')
    foreach ($option in $Options) {
        switch -Regex ($option) {
            '^(-y|--?yes)$' { $flags += '-Yes'; break }
            '^(--keep-config|-KeepConfig)$' { $flags += '-KeepConfig'; break }
            '^--?(purge|complete)$' { $flags += '-Purge'; break }
            '^(-h|--help)$' { Write-Output $usage; return }
            default { Stop-WithError "Unknown uninstall option: $option`n$usage" 2 }
        }
    }
    $flags = @($flags | Select-Object -Unique)

    Invoke-Installer $flags
}

# Mirrors the launch path in Start-App without starting anything.
function Write-OpenPlan([string[]]$Launch, [string]$Desktop) {
    $shown = @($Launch | Where-Object { $_ } | ForEach-Object { if ($_ -like 'flesh-pair://*') { Get-PairRedacted $_ } else { $_ } })
    Write-DryHeader ((@('flesh') + $shown) -join ' ')
    if (Test-LocalUrl $FleshUrl) { Write-StartPlan }
    if ($Desktop) {
        Write-Would ((@($Desktop) + $shown) -join ' ')
    } else {
        Write-Item 'SKIPPED' 'flesh-desktop.exe is not installed: falls back to the browser'
        for ($i = 0; $i -lt $Launch.Count; $i++) {
            if ($Launch[$i] -eq '--server') { $i++; continue }
            if ($Launch[$i] -like 'flesh-pair://*') {
                Write-Would "POST $FleshUrl/api/mesh/join"
                Write-More "pairs this machine with: $(Get-PairTarget $Launch[$i])"
            } elseif ($Launch[$i] -and $Launch[$i] -notlike '-*') {
                Write-Would "POST $FleshUrl/api/projects/open"
                Write-More "project: $($Launch[$i])"
            }
        }
        Write-Would "open $FleshUrl in the default browser"
    }
    Write-DryFooter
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
    $desktop = Find-DesktopBin
    if ($DryRun) {
        Write-OpenPlan $launch $desktop
        return
    }
    if (Test-LocalUrl $FleshUrl) { Start-Daemon -Quiet }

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

function Invoke-DaemonCommand([string]$Action) {
    if ($DryRun -and $Action -in @('start', 'stop', 'restart', 'logs')) {
        Write-DryHeader "flesh daemon $Action"
        switch ($Action) {
            'start' { Write-StartPlan }
            'stop' { Write-StopPlan 'flesh-daemon' }
            'restart' { Write-StopPlan 'flesh-daemon'; Write-StartPlan -AssumeStopped }
            'logs' { Write-Would "Get-Content $LogFile -Tail 80 -Wait (read-only, follows until Ctrl-C)" }
        }
        Write-DryFooter
        return
    }
    switch ($Action) {
        'start' { Start-Daemon }
        'stop' { Stop-FleshProcess 'flesh-daemon'; Write-Good "flesh-daemon stopped$(Select-Gore ': the heart is still' '')" }
        'restart' {
            Stop-FleshProcess 'flesh-daemon'
            Start-Daemon -Quiet
            $expected = Get-InstalledVersion
            if ($expected -and (Get-DaemonVersion $LocalUrl $expected) -cne $expected) {
                throw "FLESH v$expected is installed but not running. Check $LogFile"
            }
            $marker = Join-Path $FleshHome '.version'
            if (Test-Path -LiteralPath "$marker.pending") {
                Move-Item -LiteralPath "$marker.pending" -Destination $marker -Force
            }
            Write-Good "flesh-daemon online at $LocalUrl"
        }
        'status' { Show-Status }
        'logs' {
            if (-not (Test-Path -LiteralPath $LogFile)) { throw "No daemon log yet at $LogFile" }
            Get-Content -LiteralPath $LogFile -Tail 80 -Wait
        }
        default { Stop-WithError "Unknown daemon command: $Action" 2 }
    }
}

function New-Invite {
    if ($DryRun) {
        Write-DryHeader 'flesh invite'
        if (Test-LocalUrl $FleshUrl) { Write-StartPlan }
        Write-Would "POST $FleshUrl/api/mesh/invite"
        $credential = 'no credential: this origin is not supported'
        try { $credential = Get-OwnerHeaderPath } catch { }
        Write-More "as owner, with $credential"
        Write-More 'mints one single-use flesh-pair://v1/... URI that expires'
        Write-DryFooter
        return
    }
    if (Test-LocalUrl $FleshUrl) { Start-Daemon -Quiet }
    $reply = Invoke-OwnerApi 'POST' '/api/mesh/invite'
    # Scripts read the raw JSON; only a person at a console gets the pretty version.
    if (-not $IsConsole -or $reply -notmatch '"(flesh-pair://v1/[^"]*)"') {
        Write-Output $reply
        return
    }
    Write-Step "$(Select-Gore 'Fresh graft ready. ' '')Run this on the other machine (single use, expires soon):"
    Write-Host ''
    Write-Host "  $($C.Bone)flesh join '$($Matches[1])'$($C.Reset)"
    Write-Host ''
}

function Join-Cluster([string]$Uri) {
    if ($Uri -notlike 'flesh-pair://*') { Stop-WithError "Usage: flesh join 'flesh-pair://v1/...' [--dry-run]" 2 }
    if ($DryRun) {
        Write-DryHeader 'flesh join'
        if (Test-LocalUrl $FleshUrl) { Write-StartPlan }
        Write-Would "POST $FleshUrl/api/mesh/join"
        Write-More "body: {`"uri`":`"$(Get-PairRedacted $Uri)`"}"
        Write-More "pairs this machine with: $(Get-PairTarget $Uri)"
        Write-More 'the invite stays unused'
        Write-DryFooter
        return
    }
    if (Test-LocalUrl $FleshUrl) { Start-Daemon -Quiet }
    if ($IsConsole) { Write-Step "$(Select-Gore 'Suturing this machine to' 'Linking this machine to') $(Get-PairTarget $Uri)..." }
    $reply = Invoke-OwnerApi 'POST' '/api/mesh/join' @{ uri = $Uri }
    if ($IsConsole) {
        Write-Good "Linked with $(Get-PairTarget $Uri)$(Select-Gore '. One flesh.' '.')"
    } else {
        Write-Output $reply
    }
}

$command = ''
$rest = @()
if ($CliArgs.Count -gt 0) { $command = $CliArgs[0] }
if ($CliArgs.Count -gt 1) { $rest = @($CliArgs[1..($CliArgs.Count - 1)]) }

try {
    switch ($command) {
        { $_ -in @('-h', '--help', 'help') } { Show-Usage; break }
        'daemon' {
            $sub = 'status'
            if ($rest.Count -gt 0) { $sub = $rest[0] }
            Invoke-DaemonCommand $sub
            break
        }
        'status' { Show-Status; break }
        'invite' { New-Invite; break }
        'join' {
            $uri = ''
            if ($rest.Count -gt 0) { $uri = $rest[0] }
            Join-Cluster $uri
            break
        }
        { $_ -in @('version', '-v', '--version') } {
            Write-ReadOnlyNote
            $installed = Get-InstalledVersion
            if ($installed) { Write-Output "flesh v$installed" } else { Write-Output 'flesh (dev / unknown version)' }
            break
        }
        { $_ -in @('update', 'upgrade') } { Update-Flesh $rest; break }
        'uninstall' { Uninstall-Flesh $rest; break }
        default { Start-App $CliArgs }
    }
} catch {
    Stop-WithError $_.Exception.Message
}
exit 0
