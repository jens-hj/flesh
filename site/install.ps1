# FLESH One-Line Installer (Windows 10/11 x86_64)
# Usage:
#   irm https://flesh.sh/install.ps1 | iex
#   $env:FLESH_PAIR_URI = 'flesh-pair://v1/...'; irm https://flesh.sh/install.ps1 | iex
#   powershell -ExecutionPolicy Bypass -File install.ps1 [-Update | -Reinstall | -Uninstall] [-Yes]
#       [-DryRun] [-Version 0.1.3] [-PairUri 'flesh-pair://v1/...'] [-Server <url>] [-Port 8787]
# Preview (works with install, -Update, -Reinstall, -Uninstall, -Purge, and a pairing URI):
#   & ([scriptblock]::Create((irm https://flesh.sh/install.ps1))) -DryRun
#   -DryRun       Print every action this run would take, then stop. Nothing is downloaded, written,
#                 stopped, or removed. Aliases: --dry-run, -n, and FLESH_DRY_RUN=1.
# Uninstall (removes processes, shortcuts, PATH entry, Tailscale Serve rule, program files, and cache;
# keeps user data in ~\.flesh\projects and ~\.config\flesh):
#   & ([scriptblock]::Create((irm https://flesh.sh/install.ps1))) -Uninstall [-Purge] [-Yes]
#   -Purge        Also remove all user data: projects, worktrees, settings, mesh keys (alias: -Complete).
#   -Yes          Do not ask. Required for -Purge when there is no terminal to ask on.
#   -KeepConfig   Accepted for compatibility; keeping user data is the default (alias: keep-config).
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
    [Alias('Complete')][switch]$Purge,
    [Alias('keep-config')][switch]$KeepConfig,
    [switch]$Yes,
    [Alias('n', 'dry-run')][switch]$DryRun,
    # Catches GNU-style spellings such as --dry-run, which PowerShell passes as plain text.
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Extra = @()
)

# Under `irm | iex` this file runs in the caller's own session, so everything lives in a child scope
# and nothing outside the -File path at the bottom may call `exit` (it would close the terminal).
$fleshInstall = {
    param($PairUri, $Version, $Server, $Port, $Update, $Reinstall, $Uninstall, $Purge, $KeepConfig, $Yes, $DryRun, $Extra)

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'

    # business.flesh.sh serves this file with the next line set to business (see scripts/deploy-site-k8s.sh).
    $SiteStyle = 'flesh'
    # Business mode for a machine with no saved settings. A style already chosen there always wins.
    $settingsFile = Join-Path $HOME '.config\flesh\settings.json'
    $presetBusiness = $SiteStyle -eq 'business' -and -not $env:FLESH_NO_GORE -and -not (Test-Path -LiteralPath $settingsFile)
    if ($presetBusiness) { $env:FLESH_NO_GORE = '1' }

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
    # Only the lines above needed it; under `irm | iex` it would stay set in the caller's session.
    if ($presetBusiness) { Remove-Item Env:\FLESH_NO_GORE }

    # A mistyped flag must never turn a preview into a real install, so unknown words are errors.
    $words = @(@($PairUri) + @($Extra) | Where-Object { $_ })
    $PairUri = ''
    foreach ($word in $words) {
        switch -Regex ($word) {
            '^flesh-pair://' { $PairUri = $word; break }
            '^(--?dry-?run|-n)$' { $DryRun = $true; break }
            '^(--?yes|-y)$' { $Yes = $true; break }
            '^--?update$' { $Update = $true; break }
            '^--?reinstall$' { $Reinstall = $true; break }
            '^--?uninstall$' { $Uninstall = $true; break }
            '^--?(purge|complete)$' { $Purge = $true; break }
            '^--?keep-?config$' { $KeepConfig = $true; break }
            default { throw "Unknown option: $word (nothing was changed)" }
        }
    }
    if ($env:FLESH_DRY_RUN -eq '1') { $DryRun = $true }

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
    $noPrompt = $Yes -or $Update -or $Reinstall -or $env:FLESH_NONINTERACTIVE -eq '1'

    if ($Purge -and $KeepConfig) { throw 'Use only one of -KeepConfig and -Purge.' }
    if ($Purge) { $Uninstall = $true }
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
        return -not $noPrompt -and -not $DryRun -and [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
    }

    function Write-MenuItem([int]$Number, [string]$Title, [string]$Explanation) {
        Write-Host "  $($C.Bold)$($C.Hot)$Number$($C.Reset)  $($C.Bold)$($C.Bone)$Title$($C.Reset)  $($C.Ash)$Explanation$($C.Reset)"
    }
    function Read-Choice([string]$Question) {
        Write-Host "$($C.Hot)$($G.Sub)$($C.Reset) ${Question}: " -NoNewline
        return "$([Console]::ReadLine())".Trim()
    }

    function Test-DaemonHealth {
        try {
            $null = Invoke-WebRequest -UseBasicParsing -Uri "$daemonUrl/api/health" -TimeoutSec 2
            return $true
        } catch {
            return $false
        }
    }

    # Runs a WebClient task with a spinner on a console, and just waits for it otherwise.
    function Wait-WebTask($Client, $Task, [string]$Message, [string]$File = '') {
        try {
            while (-not $Task.Wait(90)) {
                $have = 0
                $total = 0
                if ($File -and $Client.ResponseHeaders -and (Test-Path -LiteralPath $File)) {
                    $total = [long]"0$($Client.ResponseHeaders['Content-Length'])"
                    $have = (Get-Item -LiteralPath $File).Length
                }
                Write-SpinFrame $Message $have $total
            }
        } catch {
            throw $_.Exception.GetBaseException()
        } finally {
            Clear-Spin
        }
    }

    function Get-WebText([string]$Uri, [string]$Message) {
        if (-not $UseColor) { Write-Step "$Message..." }
        $client = New-Object Net.WebClient
        try {
            $client.Headers['User-Agent'] = 'flesh-installer'
            $task = $client.DownloadStringTaskAsync($Uri)
            Wait-WebTask $client $task $Message
            return $task.Result
        } finally {
            $client.Dispose()
        }
    }

    function Save-WebFile([string]$Uri, [string]$File, [string]$Message) {
        if (-not $UseColor) { Write-Step "$Message..." }
        $client = New-Object Net.WebClient
        try {
            $client.Headers['User-Agent'] = 'flesh-installer'
            Wait-WebTask $client $client.DownloadFileTaskAsync($Uri, $File) $Message $File
        } finally {
            $client.Dispose()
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
    # permanently flatten the user's other entries. Returns whether PATH changed.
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
            if (($others.Count -lt $entries.Count) -eq $Present) { return $false }
            if ($Present) { $others += $Directory }
            $key.SetValue('Path', ($others -join ';'), $kind)
        } finally {
            $key.Close()
        }
        # Setting any user variable broadcasts WM_SETTINGCHANGE, so new terminals see the change.
        [Environment]::SetEnvironmentVariable('FLESH_PATH_REFRESH', '1', 'User')
        [Environment]::SetEnvironmentVariable('FLESH_PATH_REFRESH', $null, 'User')
        return $true
    }

    # Whether the user PATH already holds the directory. Read-only.
    function Test-UserPathEntry([string]$Directory) {
        $entries = @("$([Environment]::GetEnvironmentVariable('Path', 'User'))" -split ';' | Where-Object { $_ })
        return @($entries | Where-Object { $_.TrimEnd('\') -ieq $Directory.TrimEnd('\') }).Count -gt 0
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

    # True only for a rooted path that is not a drive root, a profile folder, or a parent of one.
    function Test-SafeTarget([string]$Path) {
        if ([string]::IsNullOrWhiteSpace($Path) -or -not [IO.Path]::IsPathRooted($Path)) { return $false }
        $full = [IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
        if (-not $full -or $full -eq [IO.Path]::GetPathRoot("$full\").TrimEnd('\', '/')) { return $false }
        foreach ($folder in @($HOME, $env:APPDATA, $env:LOCALAPPDATA)) {
            if (-not $folder) { continue }
            $protected = [IO.Path]::GetFullPath($folder).TrimEnd('\', '/').Replace('/', '\') + '\'
            if ($protected.StartsWith($full.Replace('/', '\') + '\', [StringComparison]::OrdinalIgnoreCase)) { return $false }
        }
        return $true
    }

    $tally = @{ Removed = 0; Failed = 0; Planned = @() }
    function Write-Removed([string]$Message) {
        $tally.Removed++
        if ($DryRun) { Write-Item 'REMOVE' $Message } else { Write-Item 'REMOVED' $Message }
    }
    function Write-Failed([string]$Message) { $tally.Failed++; Write-Warn "could not remove $Message" }

    # Silent when the path does not exist.
    function Remove-FleshPath([string]$Label, [string]$Path) {
        if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return }
        if (-not (Test-SafeTarget $Path)) {
            Write-Failed "${Label}: refusing unsafe path '$Path'"
            return
        }
        if ($DryRun) {
            # A real run finds each path gone the second time, so list it once.
            if ($tally.Planned -contains $Path) { return }
            $tally.Planned += $Path
            Write-Removed "${Label}: $Path"
            return
        }
        try {
            Invoke-WithRetry { if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Recurse -Force } }
            Write-Removed "${Label}: $Path"
        } catch {
            Write-Failed "${Label}: $Path ($($_.Exception.Message))"
        }
    }

    # Runs a program hidden with a time limit and returns its stdout ('' on failure).
    function Invoke-Bounded([string]$File, [string]$Arguments, [int]$Seconds) {
        try {
            $info = New-Object Diagnostics.ProcessStartInfo $File, $Arguments
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $process = [Diagnostics.Process]::Start($info)
            $stdout = $process.StandardOutput.ReadToEndAsync()
            $null = $process.StandardError.ReadToEndAsync()
            if (-not $process.WaitForExit($Seconds * 1000)) {
                $process.Kill()
                return ''
            }
            if ($stdout.Wait(2000)) { return $stdout.Result }
        } catch { }
        return ''
    }

    function Find-Program([string]$Name, [string]$Fallback) {
        $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { return $command.Source }
        if ($Fallback -and (Test-Path -LiteralPath $Fallback)) { return $Fallback }
        return ''
    }

    function Remove-TailscaleServe {
        $fallback = ''
        if ($env:ProgramFiles) { $fallback = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe' }
        $tailscale = Find-Program 'tailscale' $fallback
        if (-not $tailscale) { return }

        # The login shortcut knows which port was used, unless the caller named one.
        $servePort = $portNumber
        if (-not $Port -and -not $env:FLESH_PORT -and (Test-Path -LiteralPath $startupShortcut)) {
            try {
                $arguments = (New-Object -ComObject WScript.Shell).CreateShortcut($startupShortcut).Arguments
                if ($arguments -match "FLESH_PORT = '(\d{1,5})'") { $servePort = $Matches[1] }
            } catch { }
        }
        $rule = "(?m)^https://\S*:$servePort\b"
        $before = Invoke-Bounded $tailscale 'serve status' 5
        if ($DryRun) {
            if ($before -match $rule) {
                Write-Removed "Tailscale Serve rule: https :$servePort (tailscale serve --https=$servePort off)"
            } else {
                Write-Item 'SKIPPED' "Tailscale Serve: no rule on https :$servePort"
            }
            return
        }
        $null = Invoke-Bounded $tailscale "serve --https=$servePort off" 8
        if ($before -notmatch $rule) { return }
        if ((Invoke-Bounded $tailscale 'serve status' 5) -match $rule) {
            Write-Failed "Tailscale Serve rule (run: tailscale serve --https=$servePort off)"
        } else {
            Write-Removed "Tailscale Serve rule: https :$servePort"
        }
    }

    function Invoke-Uninstall {
        if ([string]::IsNullOrWhiteSpace($HOME) -or -not (Test-SafeTarget (Join-Path $HOME '.flesh'))) {
            throw 'Refusing to uninstall: the user profile folder is not set.'
        }
        $full = [IO.Path]::GetFullPath($fleshHome).TrimEnd('\', '/')
        $isCustom = $full -ine [IO.Path]::GetFullPath((Join-Path $HOME '.flesh'))
        if (-not (Test-SafeTarget $fleshHome)) { throw "Refusing to uninstall: unsafe FLESH_HOME '$fleshHome'." }
        # FLESH_HOME is user-supplied, so prove it is a FLESH install before deleting from it.
        if ($isCustom -and (Test-Path -LiteralPath $full)) {
            $isInstall = (Test-Path -LiteralPath $versionFile) -or (Test-Path -LiteralPath (Join-Path $binDir 'flesh-daemon.exe'))
            if (-not $isInstall) {
                throw "Refusing to delete $full - it does not look like a FLESH install."
            }
        }

        # The daemon always keeps projects under ~\.flesh, even when FLESH_HOME points elsewhere.
        $dataHome = [IO.Path]::GetFullPath((Join-Path $HOME '.flesh'))
        $projects = Join-Path $dataHome 'projects'
        $git = Find-Program 'git' ''
        $worktrees = @()
        if (Test-Path -LiteralPath $projects) {
            $worktrees = @(Get-ChildItem -LiteralPath $projects -Directory | ForEach-Object {
                    $parent = Join-Path $_.FullName 'worktrees'
                    if (Test-Path -LiteralPath $parent) { Get-ChildItem -LiteralPath $parent -Directory }
                } | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.git') -PathType Leaf })
        }
        # Ask what to do, unless the command line already said.
        if (-not $Purge -and (Test-CanPrompt)) {
            if ($KeepConfig) {
                if ((Read-Choice 'Uninstall FLESH? Projects and settings are kept. [Y/n]') -notmatch '^(y(es)?)?$') {
                    Write-Step 'Cancelled - no changes made.'
                    return
                }
            } else {
                Write-Banner (Select-Gore 'Cut FLESH out of this machine' 'Uninstall FLESH') 'nothing is removed until you choose'
                while ($true) {
                    Write-Host ''
                    Write-MenuItem 1 'Uninstall' 'keeps ~\.flesh\projects and ~\.config\flesh'
                    Write-MenuItem 2 'Purge everything' 'also deletes projects, settings, mesh keys'
                    Write-MenuItem 3 'Dry-run preview' 'lists every item, removes nothing'
                    Write-MenuItem 4 'Cancel' ''
                    $answer = Read-Choice 'Choose [1-4] (default 1)'
                    if ($answer -in @('', '1')) { break }
                    if ($answer -eq '2') { $Purge = $true; break }
                    if ($answer -eq '3') {
                        # Child scope, so the preview's $DryRun cannot reach the real run. $tally is shared, so reset it.
                        & { $DryRun = $true; Invoke-UninstallSteps }
                        $tally.Removed = 0
                        $tally.Failed = 0
                        $tally.Planned = @()
                        continue
                    }
                    if ($answer -in @('4', 'q')) {
                        Write-Step 'Cancelled - no changes made.'
                        return
                    }
                    throw "Invalid selection: $answer (nothing was removed)"
                }
            }
        }

        if ($Purge) {
            # Commits made in agent worktrees stay in the source repository; uncommitted edits do not.
            if ($git) {
                foreach ($worktree in $worktrees) {
                    if ((Invoke-Bounded $git "--no-optional-locks -C `"$($worktree.FullName)`" status --porcelain" 15).Trim()) {
                        Write-Warn "agent worktree has uncommitted changes: $($worktree.FullName)"
                    }
                }
            }
            if (Test-CanPrompt) {
                Write-Warn '~\.flesh\projects and ~\.config\flesh (projects, worktrees, settings, mesh keys) will be permanently deleted.'
                if ((Read-Choice 'Permanently delete FLESH and all of its data? [y/N]') -notmatch '^y(es)?$') {
                    Write-Step 'Cancelled - no changes made.'
                    return
                }
            } elseif (-not $noPrompt -and -not $DryRun) {
                throw '-Purge permanently deletes ~\.flesh\projects and ~\.config\flesh; add -Yes to confirm (nothing was removed).'
            }
        }

        Invoke-UninstallSteps
    }

    # Removes everything, or with $DryRun walks the same checklist and only reports it.
    # Runs inside Invoke-Uninstall and reads the paths that it validated.
    function Invoke-UninstallSteps {
        if ($DryRun) {
            if ($Purge) {
                Write-DryHeader 'uninstall FLESH and purge all data'
            } else {
                Write-DryHeader 'uninstall FLESH, keep projects and settings'
            }
        } else {
            Write-Dither
            if ($Purge) {
                Write-Step (Select-Gore 'Flaying FLESH to the bone (purge)...' 'Uninstalling FLESH and all of its data...')
            } else {
                Write-Step (Select-Gore 'Cutting FLESH out of this machine...' 'Uninstalling FLESH...')
            }
            Set-Location -LiteralPath $HOME
        }
        foreach ($name in @('flesh-desktop', 'flesh-daemon')) {
            $wasRunning = [bool](Get-Process -Name $name -ErrorAction SilentlyContinue)
            if (-not $DryRun) { Stop-FleshProcess $name }
            if ($wasRunning) { Write-Removed "process: $name.exe" }
        }
        if (Get-Command Get-ScheduledTask -ErrorAction SilentlyContinue) {
            foreach ($task in @(Get-ScheduledTask -TaskPath '\' -ErrorAction SilentlyContinue |
                        Where-Object { $_.TaskName -in @('FLESH', 'FLESH Daemon', 'flesh-daemon') })) {
                try {
                    if (-not $DryRun) { Unregister-ScheduledTask -InputObject $task -Confirm:$false }
                    Write-Removed "scheduled task: $($task.TaskName)"
                } catch {
                    Write-Failed "scheduled task: $($task.TaskName) ($($_.Exception.Message))"
                }
            }
        }
        Remove-TailscaleServe

        Remove-FleshPath 'login startup' $startupShortcut
        Remove-FleshPath 'Start Menu shortcut' $menuShortcut
        $desktop = [Environment]::GetFolderPath('Desktop')
        if ($desktop) { Remove-FleshPath 'Desktop shortcut' (Join-Path $desktop 'FLESH.lnk') }
        try {
            if ($DryRun) {
                if (Test-UserPathEntry $binDir) { Write-Removed "user PATH entry: $binDir" }
            } elseif (Set-UserPathEntry $binDir $false) { Write-Removed "user PATH entry: $binDir" }
        } catch {
            Write-Failed "user PATH entry: $binDir ($($_.Exception.Message))"
        }

        if ($Purge -and $git) {
            # Unregister agent worktrees so the user's repositories keep no stale entries.
            foreach ($worktree in $worktrees) {
                $link = [IO.File]::ReadAllText((Join-Path $worktree.FullName '.git')).Trim()
                if ($link -match '^gitdir: (.+)[\\/]worktrees[\\/][^\\/]+$') {
                    if ($DryRun) {
                        Write-Would "git --git-dir=`"$($Matches[1])`" worktree remove --force `"$($worktree.FullName)`""
                        continue
                    }
                    $null = Invoke-Bounded $git "--git-dir=`"$($Matches[1])`" worktree remove --force `"$($worktree.FullName)`"" 60
                }
            }
        }

        # `flesh uninstall` runs from flesh.cmd, which cmd.exe is still reading. Leave that one file
        # and let a hidden cmd.exe delete it once the wrapper has exited.
        $wrapper = Join-Path $binDir 'flesh.cmd'
        $deferWrapper = -not $DryRun -and $env:FLESH_CMD_WRAPPER -and $env:FLESH_CMD_WRAPPER -ieq $wrapper -and (Test-Path -LiteralPath $wrapper)
        if ($deferWrapper) {
            foreach ($item in @(Get-ChildItem -LiteralPath $binDir -Force | Where-Object { $_.Name -ne 'flesh.cmd' })) {
                Remove-FleshPath 'program files' $item.FullName
            }
        } else {
            Remove-FleshPath 'program files' $binDir
        }
        foreach ($name in @('lib', 'web', 'fonts', 'icon.svg', '.version', '.version.pending')) {
            Remove-FleshPath 'program files' (Join-Path $full $name)
        }
        if ($isCustom) {
            foreach ($name in @('bin', 'lib', 'web', 'fonts', 'icon.svg', '.version', '.version.pending')) {
                Remove-FleshPath 'program files' (Join-Path $dataHome $name)
            }
        }
        if ($Purge) {
            Remove-FleshPath 'projects & worktrees' $projects
            if ($deferWrapper -and -not $isCustom) {
                foreach ($item in @(Get-ChildItem -LiteralPath $full -Force | Where-Object { $_.Name -ne 'bin' })) {
                    Remove-FleshPath 'program files' $item.FullName
                }
            } else {
                Remove-FleshPath 'program files' $dataHome
            }
        }
        # Only empty folders go here, so user data always survives a plain uninstall.
        foreach ($folder in @($projects, $dataHome, $full, $configDir)) {
            if (-not $DryRun -and (Test-Path -LiteralPath $folder) -and -not (Get-ChildItem -LiteralPath $folder -Force | Select-Object -First 1)) {
                Remove-Item -LiteralPath $folder -Force -ErrorAction SilentlyContinue
            }
        }
        if ($deferWrapper) {
            $cleanup = '/d /s /c "ping -n 4 127.0.0.1 >nul & del /q "{0}" & rd "{1}" & rd "{2}""' -f $wrapper, $binDir, $full
            Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList $cleanup `
                -WindowStyle Hidden -WorkingDirectory $env:SystemRoot
            Write-Removed "command: $wrapper (deleted when this command exits)"
        }
        Remove-FleshPath 'legacy node' (Join-Path $HOME '.flesh-node')
        if ($env:LOCALAPPDATA) { Remove-FleshPath 'app data' (Join-Path $env:LOCALAPPDATA 'FLESH') }
        if ($env:APPDATA) { Remove-FleshPath 'app data' (Join-Path $env:APPDATA 'FLESH') }
        Remove-FleshPath 'cache' $cacheDir
        if ($DryRun) {
            if ($Purge) {
                Remove-FleshPath 'config & mesh keys' $configDir
            } else {
                # An empty folder does not survive a real run, so only report folders with something in them.
                foreach ($data in @(@('projects & worktrees', $projects), @('settings & mesh keys', $configDir))) {
                    if ((Test-Path -LiteralPath $data[1]) -and (Get-ChildItem -LiteralPath $data[1] -Force | Select-Object -First 1)) {
                        Write-Item 'KEPT' "$($data[0]): $($data[1]) (--purge deletes this)"
                    }
                }
            }
            if ($tally.Failed -gt 0) {
                Write-Warn "$($tally.Failed) item(s) above could not be removed by a real run"
            } elseif ($tally.Removed -eq 0) {
                Write-Step 'No FLESH installation found: there is nothing to remove.'
            } elseif ($Purge) {
                Write-Step "$(Format-Pill 'PURGE') $($tally.Removed) items would be removed, including all user data."
            } else {
                Write-Step "$($tally.Removed) items would be removed. Your projects and settings would stay."
            }
            Write-DryFooter
            return
        }
        $kept = @()
        if ($Purge) {
            Remove-FleshPath 'config & mesh keys' $configDir
        } else {
            if (Test-Path -LiteralPath $projects) {
                $kept += '~\.flesh\projects'
            } elseif ((Test-Path -LiteralPath $dataHome) -and -not $deferWrapper) {
                $kept += '~\.flesh'
            }
            if (Test-Path -LiteralPath $configDir) { $kept += '~\.config\flesh' }
        }

        if ($tally.Failed -gt 0) {
            throw "FLESH was only partly removed: $($tally.Failed) item(s) above need attention."
        } elseif ($tally.Removed -eq 0) {
            Write-Step 'No FLESH installation found - nothing to remove.'
        } elseif ($Purge) {
            Write-Good "FLESH completely removed ($($tally.Removed) items).$(Select-Gore ' Not a drop left.' '')"
        } else {
            Write-Good "FLESH uninstalled ($($tally.Removed) items removed)."
        }
        if ($kept) { Write-Item 'KEPT' "user data in $($kept -join ' and ') (pass --purge to remove everything)" }
    }

    if ($Uninstall) {
        Invoke-Uninstall
        return
    }

    Write-Banner (Select-Gore 'Grafting onto this machine' 'Agent orchestrator installer') 'windows-x86_64'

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
    if (Test-Path -LiteralPath "$versionFile.pending") {
        $installedVer = [IO.File]::ReadAllText("$versionFile.pending").Trim()
    } elseif (Test-Path -LiteralPath $versionFile) {
        $installedVer = [IO.File]::ReadAllText($versionFile).Trim() -replace '^v', ''
    }

    if (-not $ver) {
        try {
            $latest = (Get-WebText "https://api.github.com/repos/$repo/releases/latest" `
                    "Resolving latest FLESH release from github.com/$repo" | ConvertFrom-Json).tag_name
        } catch {
            throw "Could not determine the latest release for $repo ($($_.Exception.Message)). Check https://github.com/$repo/releases"
        }
        $ver = "$latest" -replace '^v', ''
    }
    if ($ver -notmatch '^\d+\.\d+\.\d+([-+.][0-9A-Za-z.-]+)?$') { throw "Invalid release version: '$ver'" }
    $tag = "v$ver"
    $archive = "flesh-$ver-windows-x86_64.zip"
    $baseUrl = "https://github.com/$repo/releases/download/$tag"

    # INSTALL when the path is new, UPDATE when it exists.
    function Write-PlanFile([string]$Label, [string]$Path) {
        $name = 'INSTALL'
        if (Test-Path -LiteralPath $Path) { $name = 'UPDATE' }
        Write-Item $name "${Label}: $Path"
    }

    # Itemized plan of the install below. Reads the system, changes nothing.
    function Write-InstallPlan {
        switch ($action) {
            'update' { Write-DryHeader "update FLESH v$installedVer -> $tag" }
            'reinstall' { Write-DryHeader "reinstall FLESH $tag" }
            default { Write-DryHeader "install FLESH $tag" }
        }
        Write-Step 'Download and verify'
        $size = ''
        $reachable = $true
        try {
            $head = Invoke-WebRequest -UseBasicParsing -Method Head -Uri "$baseUrl/$archive" -TimeoutSec 10
            $length = [long]"0$(@($head.Headers['Content-Length'])[0])"
            if ($length) { $size = " ($([Math]::Floor($length / 1MB)) MB)" }
        } catch {
            $reachable = $false
        }
        Write-Item 'DOWNLOAD' "$baseUrl/$archive$size"
        if (-not $reachable) { Write-Warn 'that archive did not answer: a real run could fail here, before changing anything' }
        Write-Item 'DOWNLOAD' "$baseUrl/SHA256SUMS.txt"
        Write-More 'into a temporary folder that is deleted afterwards'
        Write-More 'stop unless the SHA-256 checksum matches'

        Write-Step 'Stop running copies'
        foreach ($name in @('flesh-desktop', 'flesh-daemon')) {
            $running = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
            if ($running) {
                Write-Would "Stop-Process $name (running now: pid $(@($running | ForEach-Object { $_.Id }) -join ' '))"
            } else {
                Write-Item 'SKIPPED' "$name is not running"
            }
        }

        Write-Step 'Install files'
        Write-PlanFile 'web app' (Join-Path $fleshHome 'web')
        Write-PlanFile 'fonts' (Join-Path $fleshHome 'fonts')
        Write-PlanFile 'icon' (Join-Path $fleshHome 'icon.svg')
        Write-PlanFile 'daemon' (Join-Path $binDir 'flesh-daemon.exe')
        Write-PlanFile 'desktop app' (Join-Path $binDir 'flesh-desktop.exe')
        Write-PlanFile 'command' (Join-Path $binDir 'flesh.cmd')
        Write-PlanFile 'command' $cli
        Write-PlanFile 'version' $versionFile
        if ($presetBusiness) { Write-PlanFile 'Business mode setting' $settingsFile }
        if ($Server) { Write-PlanFile "default server ($Server)" (Join-Path $configDir 'desktop.json') }

        Write-Step 'Shortcuts, PATH, and startup'
        Write-PlanFile 'Start Menu shortcut' $menuShortcut
        Write-PlanFile 'login startup' $startupShortcut
        if (Test-UserPathEntry $binDir) {
            Write-Item 'KEPT' "user PATH: $binDir is already on it"
        } else {
            Write-Item 'INSTALL' "user PATH entry: $binDir"
        }
        Write-Would "flesh daemon start (port $portNumber), then wait for $daemonUrl/api/health to report daemon_version=$ver"
        Write-Item 'SKIPPED' 'Tailscale Serve: the Windows installer only prints the command'
        if ($pair) {
            Write-Would "POST $daemonUrl/api/mesh/join"
            Write-More "body: {`"uri`":`"$(Get-PairRedacted $pair)`"}"
            Write-More "pairs this machine with: $(Get-PairTarget $pair)"
        }

        Write-Step 'Left alone'
        $projects = Join-Path $HOME '.flesh\projects'
        if (Test-Path -LiteralPath $projects) { Write-Item 'KEPT' "projects: $projects" }
        if (Test-Path -LiteralPath $configDir) { Write-Item 'KEPT' "settings & mesh keys: $configDir" }
        Write-DryFooter
    }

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
            $state = 'MISSING'
            if (Test-Path -LiteralPath $part.Path) { $state = 'PRESENT' }
            Write-Item $state "$($part.Name)  $($part.Path)"
        }
        if (Test-DaemonHealth) { Write-Item 'ONLINE' "Daemon:      $daemonUrl is currently running" }
        if (Test-Path -LiteralPath $configDir) { Write-Item 'KEPT' "Config/mesh: $configDir (preserved on update/reinstall)" }
        Write-Host ''

        if ($Update) {
            $action = 'update'
        } elseif ($Reinstall) {
            $action = 'reinstall'
        } elseif (Test-CanPrompt) {
            $choices = @()
            if ($isUpdate) {
                $choices += @{ Action = 'update'; Label = "Update to $tag"; Note = 'recommended, keeps settings and mesh' }
                $choices += @{ Action = 'reinstall'; Label = "Clean reinstall $tag"; Note = 'keeps settings and mesh' }
            } elseif ($isPartial) {
                $choices += @{ Action = 'reinstall'; Label = "Repair with $tag"; Note = 'recommended, keeps settings and mesh' }
            } else {
                $choices += @{ Action = 'reinstall'; Label = "Reinstall $tag"; Note = 'recommended, keeps settings and mesh' }
            }
            $choices += @{ Action = 'uninstall'; Label = 'Uninstall...'; Note = 'asks what to keep first' }
            $choices += @{ Action = 'preview'; Label = 'Dry-run preview'; Note = 'lists every step of option 1, changes nothing' }
            $choices += @{ Action = 'cancel'; Label = 'Cancel'; Note = '' }

            while ($true) {
                for ($i = 0; $i -lt $choices.Count; $i++) { Write-MenuItem ($i + 1) $choices[$i].Label $choices[$i].Note }
                $answer = Read-Choice "Choose [1-$($choices.Count)] (default 1)"
                if ($answer -eq '') { $answer = '1' }
                if ($answer -eq 'q') { $answer = "$($choices.Count)" }
                if ($answer -notmatch '^\d$' -or [int]$answer -lt 1 -or [int]$answer -gt $choices.Count) {
                    throw "Invalid selection: $answer (nothing was changed)"
                }
                $action = $choices[[int]$answer - 1].Action
                if ($action -ne 'preview') { break }
                $action = $choices[0].Action
                Write-InstallPlan
                Write-Host ''
            }
            if ($action -eq 'cancel') {
                Write-Step 'Cancelled - no changes made.'
                return
            }
            if ($action -eq 'uninstall') {
                Invoke-Uninstall
                return
            }
            Write-Host ''
        } elseif ($isUpdate) {
            $action = 'update'
            if (-not $DryRun) { Write-Step "Non-interactive mode: updating FLESH v$installedVer -> $tag..." }
        } else {
            $action = 'reinstall'
            if (-not $DryRun) { Write-Step "Non-interactive mode: reinstalling / repairing FLESH $tag..." }
        }
    }

    # -----------------------------------------------------------------------
    # Download and verify. Nothing installed is touched until this succeeds.
    # -----------------------------------------------------------------------
    if ($DryRun) {
        Write-InstallPlan
        return
    }
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('flesh-install-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $temp
    try {
        $archivePath = Join-Path $temp $archive
        $sumsPath = Join-Path $temp 'SHA256SUMS.txt'
        foreach ($download in @(@($archive, $archivePath), @('SHA256SUMS.txt', $sumsPath))) {
            try {
                Save-WebFile "$baseUrl/$($download[0])" $download[1] "$(Select-Gore 'Drawing blood: downloading' 'Downloading') $($download[0])"
            } catch {
                throw "Failed to download $baseUrl/$($download[0]) ($($_.Exception.Message)). See https://github.com/$repo/releases for releases with a Windows build."
            }
        }

        Write-Good "Downloaded FLESH $tag"
        $pattern = '^([0-9A-Fa-f]{64}) [ *]' + [regex]::Escape($archive) + '$'
        $expected = @([IO.File]::ReadAllLines($sumsPath) | Where-Object { $_ -match $pattern } | ForEach-Object { $_.Substring(0, 64) })
        if ($expected.Count -ne 1) { throw "Checksum entry missing for $archive" }
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash
        if ($actual -ine $expected[0]) { throw "SHA-256 mismatch for $archive (expected $($expected[0]), got $actual)" }
        Write-Good (Select-Gore 'Blood type matches (SHA-256 verified)' 'SHA-256 verified')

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

        Write-Step "$(Select-Gore 'Grafting' 'Installing') FLESH into $fleshHome..."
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
        [IO.File]::WriteAllText("$versionFile.pending", "$ver`n")
        # Before the daemon first starts, so the app and the flesh command open in Business mode too.
        if ($presetBusiness -and -not (Test-Path -LiteralPath $settingsFile)) {
            [IO.File]::WriteAllText($settingsFile, "{`"no_gore`":true}`n")
        }
    } finally {
        Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
    }

    if ($Server) {
        [IO.File]::WriteAllText((Join-Path $configDir 'desktop.json'), (ConvertTo-Json -InputObject @{ server_url = $Server } -Compress) + "`n")
    }

    try {
        $null = Set-UserPathEntry $binDir $true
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
        Write-Good 'Added FLESH to the Start Menu and the daemon to login startup'
    } catch {
        Write-Warn "Could not create shortcuts: $($_.Exception.Message)"
    }

    Write-Step (Select-Gore 'Waking the heart (flesh-daemon)...' 'Starting flesh-daemon...')
    $deadline = (Get-Date).AddSeconds(15)
    $started = Invoke-FleshCli @('daemon', 'start')
    do {
        try {
            $health = Invoke-RestMethod -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 1 -Uri "$daemonUrl/api/health"
        } catch { $health = $null }
        $online = $started -and $health.daemon_version -ceq $ver -and $health.ok -ne $false
        if ($online -or -not $started) { break }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if (-not $online) { throw "FLESH $tag is installed but not running. Run: flesh daemon restart" }
    Move-Item -LiteralPath "$versionFile.pending" -Destination $versionFile -Force
    Write-Good "flesh-daemon $tag online at $daemonUrl$(Select-Gore ' and beating' '')"

    if ($pair) {
        Write-Step "$(Select-Gore 'Suturing into' 'Joining') FLESH Ed25519 mesh cluster..."
        if ($online -and (Invoke-FleshCli @('join', $pair))) {
            Write-Good "Linked cleanly into cluster!$(Select-Gore ' One flesh.' '')"
            # The invite is single-use, so do not leave it behind for the next run in this session.
            Remove-Item Env:\FLESH_PAIR_URI -ErrorAction SilentlyContinue
        } else {
            Write-Warn "Mesh join deferred - run: flesh join '$pair'"
        }
    }

    Write-Host ''
    Write-Dither
    $alive = ''
    if ($online) { $alive = Select-Gore ' It lives.' '' }
    switch ($action) {
        'update' { Write-Good "FLESH updated to $tag!" }
        'reinstall' { Write-Good "FLESH $tag reinstalled!" }
        default { Write-Good "FLESH $tag installed!$alive" }
    }
    Write-Host "  Launch:   flesh           (or open FLESH from the Start Menu)"
    Write-Host "  Status:   flesh status    (daemon: $daemonUrl)"
    if ($presetBusiness) { Write-Host "  Style:    Business mode  (change it in Settings)" }
    Write-Host "  Update:   flesh update"
    Write-Host "  Pair:     flesh invite  |  flesh join 'flesh-pair://v1/...'"
    if (Get-Command tailscale -ErrorAction SilentlyContinue) {
        Write-Host "  Tailnet:  tailscale serve --bg --https=$portNumber $daemonUrl"
    }
    if ($action -ne 'update') { Write-Host "  Note:     other terminals that are already open need a restart to find 'flesh'" }
}

try {
    & $fleshInstall $PairUri $Version $Server $Port $Update $Reinstall $Uninstall $Purge $KeepConfig $Yes $DryRun $Extra
} catch {
    if (-not $PSCommandPath) { throw "FLESH installer: $($_.Exception.Message)" }
    if ([Console]::IsOutputRedirected -or $env:NO_COLOR) {
        Write-Host "error: $($_.Exception.Message)"
    } else {
        Write-Host 'error: ' -ForegroundColor Red -NoNewline
        Write-Host $_.Exception.Message
    }
    exit 1
}
