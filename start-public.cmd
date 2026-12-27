@echo off
cd /d "%~dp0"
title Anubis Live - Public Mobile Tunnel
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-public.ps1"
if errorlevel 1 pause
