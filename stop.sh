#!/bin/bash
# Stop local static server for Stool Size Detector (macOS / Linux)
cd "$(dirname "$0")"

if [ -f server.pid ]; then
  PID=$(cat server.pid)
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    echo "Stopped server PID $PID"
  else
    echo "No running process for PID $PID"
  fi
  rm -f server.pid
else
  # Fallback: free port 8080 if pid file is missing
  PIDS=$(lsof -tiTCP:8080 -sTCP:LISTEN 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    kill $PIDS
    echo "Stopped process(es) on port 8080: $PIDS"
  else
    echo "No server was running."
  fi
fi
