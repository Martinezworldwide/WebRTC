#!/usr/bin/env python3
"""
Local app server: static files + live PoopCheck API proxy.
Images are forwarded for analysis only — nothing is saved to disk.
"""
import http.server
import os
import socketserver
import ssl
import traceback
import urllib.error
import urllib.request

# PoopCheck public demo endpoint (same as poopcheck.app/demo)
POOPCHECK_ANALYZE_URL = "https://poopcheck.app/api/analyze/"
HOST = "127.0.0.1"
PORT = 8080

# Browser-like headers required by PoopCheck edge protection
POOPCHECK_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    ),
    "Origin": "https://poopcheck.app",
    "Referer": "https://poopcheck.app/demo/",
    "Accept": "text/event-stream, application/json, */*",
}


class AppHandler(http.server.SimpleHTTPRequestHandler):
    """Serve the app and proxy /api/analyze to PoopCheck without storing uploads."""

    def end_headers(self):
        # Allow browser calls to the local proxy from the same origin
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def do_OPTIONS(self):
        # CORS preflight for the analyze proxy
        if self.path.startswith("/api/analyze"):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            return
        self.send_error(404)

    def do_POST(self):
        if self.path.rstrip("/") == "/api/analyze":
            self._proxy_poopcheck_analyze()
            return
        self.send_error(404)

    def _proxy_poopcheck_analyze(self):
        # Read multipart body from browser and stream it straight to PoopCheck
        content_length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(content_length) if content_length > 0 else b""

        content_type = self.headers.get("Content-Type", "")
        if not content_type.startswith("multipart/form-data"):
            self.send_response(400)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":"Expected multipart image upload"}')
            return

        headers = dict(POOPCHECK_HEADERS)
        headers["Content-Type"] = content_type
        headers["Content-Length"] = str(len(body))

        request = urllib.request.Request(
            POOPCHECK_ANALYZE_URL,
            data=body,
            headers=headers,
            method="POST",
        )

        try:
            # Explicit TLS context — avoids some macOS/Python SSL handshake failures
            ssl_context = ssl.create_default_context()
            with urllib.request.urlopen(request, timeout=120, context=ssl_context) as upstream:
                self.send_response(upstream.status)
                for key, value in upstream.headers.items():
                    lowered = key.lower()
                    # Skip hop-by-hop headers; stream body as-is
                    if lowered in ("transfer-encoding", "connection", "content-encoding"):
                        continue
                    self.send_header(key, value)
                self.end_headers()

                while True:
                    chunk = upstream.read(8192)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except urllib.error.HTTPError as err:
            payload = err.read()
            self.send_response(err.code)
            self.send_header("Content-Type", err.headers.get("Content-Type", "application/json"))
            self.end_headers()
            self.wfile.write(payload)
        except Exception as err:
            # Log upstream failures so proxy issues are visible in server.log
            with open("server.log", "a", encoding="utf-8") as log_file:
                log_file.write(f"PROXY ERROR: {err}\n")
                log_file.write(traceback.format_exc())
                log_file.write("\n")
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            message = str(err).replace('"', "'")
            self.wfile.write(f'{{"error":"Proxy failed: {message}"}}'.encode("utf-8"))


def main():
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    with socketserver.TCPServer((HOST, PORT), AppHandler) as httpd:
        print(f"Server started at http://{HOST}:{PORT}")
        print(f"Open http://{HOST}:{PORT}/index.html in your browser")
        httpd.serve_forever()


if __name__ == "__main__":
    main()
