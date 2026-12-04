@echo off
chcp 65001 >nul
title PanPanLe
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found in PATH.
  pause
  exit /b 1
)
if not exist "server.js" (
  echo server.js was not found in the project root.
  pause
  exit /b 1
)
netstat -ano | findstr /R /C:":3000 .*LISTENING" >nul 2>nul
if not errorlevel 1 (
  start "" http://localhost:3000
  exit /b 0
)
start "PanPanLe server" /min cmd /c "npm.cmd start"
timeout /t 4 >nul
start "" http://localhost:3000
exit /b 0
