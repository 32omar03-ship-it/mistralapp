#!/usr/bin/env python3
"""Entwicklungsserver mit integriertem CORS-Proxy (nur Standardbibliothek).

Start: python3 server.py [PORT]        (Standard-Port: 8080)

Stellt die App statisch bereit und leitet /proxy?url=<URL> weiter –
mit Range-Unterstützung für Multi-Part-Downloads und Pause/Fortsetzen.
"""

import sys
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080

MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8'
}

FORWARDED = ('Content-Type', 'Content-Length', 'Content-Range',
             'Accept-Ranges', 'Content-Disposition', 'ETag', 'Last-Modified')


class Handler(BaseHTTPRequestHandler):

    def log_message(self, *args):
        pass

    def do_HEAD(self):
        self._handle()

    def do_GET(self):
        self._handle()

    def _handle(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/proxy':
            self._proxy(urllib.parse.parse_qs(parsed.query).get('url', [''])[0])
        else:
            self._static(parsed.path)

    def _send(self, status, body=b'', headers=None):
        self.send_response(status)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD' and body:
            self.wfile.write(body)

    def _static(self, path):
        name = 'index.html' if path == '/' else path
        file = (ROOT / name.lstrip('/')).resolve()
        if not str(file).startswith(str(ROOT)) or not file.is_file():
            self._send(404, b'Nicht gefunden.')
            return
        data = file.read_bytes()
        self._send(200, data, {'Content-Type': MIME.get(file.suffix.lower(), 'application/octet-stream')})

    def _proxy(self, target):
        if not target or not target.lower().startswith(('http://', 'https://')):
            self._send(400, 'Parameter ?url= fehlt oder ist ungültig.'.encode('utf-8'))
            return
        headers = {}
        if 'Range' in self.headers:
            headers['Range'] = self.headers['Range']
        req = urllib.request.Request(target, headers=headers, method=self.command)
        try:
            upstream = urllib.request.urlopen(req, timeout=30)
        except urllib.error.HTTPError as e:
            upstream = e
        except Exception as e:
            self._send(502, ('Proxy-Fehler: ' + str(e)).encode('utf-8'))
            return
        status = getattr(upstream, 'status', None) or getattr(upstream, 'code', 200)
        try:
            self.send_response(status)
            for k in FORWARDED:
                v = upstream.headers.get(k)
                if v:
                    self.send_header(k, v)
            self.send_header('Access-Control-Allow-Origin', '*')
            if not upstream.headers.get('Content-Length'):
                self.close_connection = True
            self.end_headers()
            if self.command != 'HEAD':
                while True:
                    chunk = upstream.read(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            upstream.close()


if __name__ == '__main__':
    server = ThreadingHTTPServer(('', PORT), Handler)
    print(f'Download Manager läuft auf http://localhost:{PORT} (Proxy: /proxy?url=…)')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
