@echo off
REM Stop local static server for Stool Size Detector (Windows)
cd /d "%~dp0"

REM Kill any python http.server bound to this project title / port 8080
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8080" ^| findstr "LISTENING"') do (
  taskkill /F /PID %%a >nul 2>&1
)

if exist server.pid del server.pid
echo Server stopped.
