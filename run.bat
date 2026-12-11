@echo off
rem YT Grade Studio - local server launcher.
rem Usage: run.bat [port] [nobrowser]   (default port 8765)
setlocal
cd /d "%~dp0"

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8765"

set "PY="
where python >nul 2>nul && set "PY=python"
if not defined PY where py >nul 2>nul && set "PY=py -3"
if not defined PY (
  echo Python was not found. Install Python 3 and run this again.
  pause
  exit /b 1
)

echo Serving %cd%
echo   http://localhost:%PORT%/
echo Close this window or press Ctrl+C to stop.
if /i not "%~2"=="nobrowser" start "" "http://localhost:%PORT%/"
%PY% -m http.server %PORT% --bind 127.0.0.1
if errorlevel 1 (
  echo.
  echo The server stopped with an error. Port %PORT% may be in use: try  run.bat 8766
  pause
)
