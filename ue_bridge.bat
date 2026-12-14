@echo off
rem YT Grade Studio - UE bridge launcher ("Send to UE" in the page talks to this).
rem Only needed for the public page (https://tomosud.github.io). On this PC, run.bat starts the page and the bridge together.
rem Usage: ue_bridge.bat [options of bridge\ue_bridge.py, e.g. --port 8796]
setlocal
cd /d "%~dp0"
title YT Grade Studio - UE bridge

rem "where python" is not enough: Windows ships a python.exe stub that only opens the Microsoft Store.
set "PY="
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)" >nul 2>nul && set "PY=python"
if not defined PY (
  echo Python 3.8 or newer was not found on this PC.
  echo.
  echo The UE bridge needs Python ^(nothing else: no packages to install^).
  echo   1. Install Python 3 from https://www.python.org/downloads/
  echo      ^(in the installer, tick "Add python.exe to PATH"^)
  echo   2. Double-click ue_bridge.bat again.
  echo.
  echo Without the bridge the page still works: use "UE values" and paste by hand.
  pause
  exit /b 1
)

%PY% bridge\ue_bridge.py %*
if errorlevel 1 (
  echo.
  echo The bridge stopped with an error ^(see the message above^).
  pause
)
