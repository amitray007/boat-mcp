# Eval test site: serves this folder on port $EVAL_SITE_PORT and logs every request as a JSON line.
import json, os, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

LOG = "/tmp/evalsite.log"
os.chdir(os.path.dirname(os.path.abspath(__file__)))


class Handler(SimpleHTTPRequestHandler):
    def record(self, body=""):
        with open(LOG, "a") as log:
            log.write(json.dumps({"t": time.time(), "method": self.command, "path": self.path,
                                  "agent": self.headers.get("User-Agent", ""), "body": body}) + "\n")

    def do_GET(self):
        self.record()
        super().do_GET()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length).decode("utf-8", "replace")
        self.record(body)
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<html><head><title>Saved</title></head><body><h1>Saved</h1></body></html>")

    def log_message(self, *args):
        pass


PORT = int(os.environ.get("EVAL_SITE_PORT", "8000"))
ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
