@echo off
setlocal
cd /d "%~dp0"
title Shake Rush Demo

set "NODE_EXE="
if exist "runtime\node.exe" set "NODE_EXE=runtime\node.exe"
if not defined NODE_EXE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_EXE=node"
)
if not defined NODE_EXE (
  echo [Shake Rush] Node.js was not found.
  echo Please use the Windows portable package, or install Node.js 20+ from https://nodejs.org/ and retry.
  pause
  exit /b 1
)

if not exist "node_modules\ws\package.json" (
  if exist "runtime\node.exe" (
    echo [Shake Rush] Bundled dependencies are missing. Please extract the whole ZIP again.
    pause
    exit /b 1
  )
  echo [Shake Rush] Installing dependencies for the first run...
  where npm >nul 2>nul
  if errorlevel 1 (
    echo [Shake Rush] npm was not found. Please install Node.js 20+ with npm and retry.
    pause
    exit /b 1
  )
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [Shake Rush] npm install failed.
    pause
    exit /b 1
  )
)

echo [Shake Rush] Starting demo server. Keep this window open while playing.
echo [Shake Rush] Big screen: http://localhost:8080/screen
echo [Shake Rush] Phone: scan the QR code shown on the big screen (same Wi-Fi/LAN).
"%NODE_EXE%" server.js
if errorlevel 1 pause
endlocal
