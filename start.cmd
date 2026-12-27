@echo off
cd /d "%~dp0"
title Anubis Live - Real-time Dashboard
echo.
echo   Anubis Live is starting...
echo   Local URL: http://127.0.0.1:8787
echo   Mobile:    http://127.0.0.1:8787/mobile
echo   Press Ctrl+C to stop.
echo.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 3; Start-Process 'http://127.0.0.1:8787/'"
node server\index.js
echo.
if errorlevel 1 pause
