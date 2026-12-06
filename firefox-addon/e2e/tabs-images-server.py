#!/usr/bin/env python3
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import sys


class FixtureHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        if self.path.split("?", 1)[0].startswith("/images/"):
            self.send_header("Cache-Control", "public, max-age=3600")
        super().end_headers()


port = int(sys.argv[1])
directory = sys.argv[2]
handler = partial(FixtureHandler, directory=directory)
ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
