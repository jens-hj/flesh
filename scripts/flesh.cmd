@echo off
rem FLESH CLI wrapper for Command Prompt, PowerShell and Windows Terminal.
rem Keep this file stable: `flesh update` replaces it while cmd.exe is still reading it.
setlocal
rem A PowerShell 7 parent leaks its module path, which breaks Windows PowerShell 5.1 cmdlets.
set "PSModulePath="
set "FLESH_CMD_WRAPPER=%~f0"
rem Installed layout keeps flesh.ps1 in lib\, off PATH, so PowerShell resolves `flesh` to this file.
set "FLESH_PS1=%~dp0..\lib\flesh.ps1"
if not exist "%FLESH_PS1%" set "FLESH_PS1=%~dp0flesh.ps1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%FLESH_PS1%" %*
exit /b %ERRORLEVEL%
