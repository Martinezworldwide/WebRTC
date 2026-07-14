@echo off
REM Start local static server for Stool Size Detector (Windows)
cd /d "%~dp0"

if exist server.pid (
  echo Server may already be running. Run stop.bat first.
  exit /b 1
)

REM server.py serves static files + live PoopCheck AI proxy on port 8080
where python >nul 2>&1
if %ERRORLEVEL%==0 (
  start "WebRTC-StoolDetector" /MIN cmd /c "python server.py"
  echo 8080> server.pid
  echo Server started at http://127.0.0.1:8080
  echo Open http://127.0.0.1:8080/index.html in your browser
  exit /b 0
)

where py >nul 2>&1
if %ERRORLEVEL%==0 (
  start "WebRTC-StoolDetector" /MIN cmd /c "py server.py"
  echo 8080> server.pid
  echo Server started at http://127.0.0.1:8080
  echo Open http://127.0.0.1:8080/index.html in your browser
  exit /b 0
)

echo Python was not found. Install Python, then run start.bat again.
exit /b 1
