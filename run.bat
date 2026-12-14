@echo off
rem YT Grade Studio - start everything with one double-click:
rem   the page (http://localhost:8765/), the bridge for "Send to UE" (same port), and the browser.
rem Usage: run.bat [port] [nobrowser]   (default port 8765)
setlocal
cd /d "%~dp0"
title YT Grade Studio

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8765"
set "OPEN=--open"
if /i "%~2"=="nobrowser" set "OPEN="

rem "where python" is not enough: Windows ships a python.exe stub that only opens the Microsoft Store.
set "PY="
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>nul && set "PY=python"
if not defined PY (
  echo Python 3.8 or newer was not found on this PC.
  echo.
  echo YT Grade Studio needs Python to run on this PC ^(nothing else: no packages to install^).
  echo   1. Install Python 3 from https://www.python.org/downloads/
  echo      ^(in the installer, tick "Add python.exe to PATH"^)
  echo   2. Double-click run.bat again.
  echo.
  echo Without it you can still use the public page: https://tomosud.github.io/yt-grade-studio/
  pause
  exit /b 1
)

%PY% bridge\ue_bridge.py --page --port %PORT% %OPEN%
if errorlevel 1 (
  echo.
  pause
)
