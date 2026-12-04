@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\install-equity-task.ps1" -RunNow %*
if errorlevel 1 pause
