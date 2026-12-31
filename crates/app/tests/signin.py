# A stand-in for the site that signs anyone in as grace, for the click tests.
import datetime
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit


class Site(BaseHTTPRequestHandler):
    def answer(self, status, body=b"{}", **headers):
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path != "/device/connect":
            return self.answer(200, b"<title>stand-in</title>", **{"Content-Type": "text/html"})
        q = parse_qs(url.query)
        self.answer(302, Location=f"http://127.0.0.1:{q['port'][0]}/callback?code=x&state={q['state'][0]}")

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/api/v1/missing":
            report = json.loads(body)
            if self.headers.get("Authorization") != "Bearer kd_test":
                return self.answer(400)
            if report.get("note") == "Two hours in OpenCode\nafter lunch" and report.get("day") == str(datetime.date.today() - datetime.timedelta(days=1)):
                (Path(os.environ["KAIROS_DIR"]) / "keyboard").write_text("yes")
                return self.answer(200)
            if report.get("note") != "Two hours in OpenCode after lunch":
                return self.answer(400)
            if not hasattr(self.server, "first"):
                self.server.first = body
                return self.answer(503)
            return self.answer(200 if body == self.server.first else 400)
        if self.path == "/api/v1/device/exchange":
            return self.answer(200, json.dumps({"token": "kd_test2", "username": "grace", "resumed": True}).encode())
        self.answer(200 if self.path == "/api/v1/device/logout" else 503)


HTTPServer(("127.0.0.1", 8999), Site).serve_forever()
