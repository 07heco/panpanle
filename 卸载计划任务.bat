@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\install-equity-task.ps1" -Uninstall %*
if errorlevel 1 pause
