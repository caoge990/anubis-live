@echo off
cd /d "%~dp0"
title Anubis Live - LAN / Mobile
set HOST=0.0.0.0
echo.
echo   Anubis Live is starting for your LAN / phone...
echo   Keep the phone and this computer on the same Wi-Fi.
echo   Open the LAN URL printed below on your phone.
echo   Press Ctrl+C to stop.
echo.
node server\index.js
if errorlevel 1 pause
