"""Local dev server: SimpleHTTPRequestHandler plus no-cache headers, so the
browser always revalidates JS modules after an edit (plain `python -m
http.server` sends no cache headers and stale modules linger)."""
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8138
    print(f'Serving on http://localhost:{port} (no-cache)')
    http.server.ThreadingHTTPServer(('', port), NoCacheHandler).serve_forever()
