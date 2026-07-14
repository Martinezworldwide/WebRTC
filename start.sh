#!/bin/bash
# Start local static server for Stool Size Detector (macOS / Linux)
cd "$(dirname "$0")"

if [ -f server.pid ]; then
  OLD_PID=$(cat server.pid)
  if kill -0 "$OLD_PID" 2>/dev/null; then
    echo "Server already running (PID $OLD_PID). Run ./stop.sh first."
    exit 1
  fi
  rm -f server.pid
fi

if command -v python3 >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1; then
  PY=python
else
  echo "Python was not found. Install Python, then run ./start.sh again."
  exit 1
fi

# Bind localhost only; server.py serves static files + live AI proxy
nohup "$PY" server.py > server.log 2>&1 &
echo $! > server.pid
echo "Server started at http://127.0.0.1:8080"
echo "Open http://127.0.0.1:8080/index.html in your browser"
