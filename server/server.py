"""Ultron local server (option A).

- Serves the app from the "app" folder at http://127.0.0.1:8765
- Saves your data to data/ultron.json (plus one backup per day in data/backups)
- Answers the Chat page (chat.py). This is the only part that sends anything to the internet.
- Listens only on 127.0.0.1, so it is NOT visible to other devices or the internet.
- Each save carries a revision number ("rev"). A save based on an old revision
  (for example from a second, outdated window) is refused, so it cannot erase newer data.
Options: --no-browser, --port 8765, --data <folder>
Uses only Python's standard library: nothing to install.
"""
import argparse
import json
import shutil
import sys
import threading
import webbrowser
from datetime import date
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import chat

ROOT = Path(__file__).resolve().parent.parent  # the project folder
APP_DIR = ROOT / "app"
MAX_BODY = 5 * 1024 * 1024  # 5 MB
MAX_CHAT_BODY = 200 * 1024  # 200 KB

args = argparse.ArgumentParser(description="Ultron local server")
args.add_argument("--port", type=int, default=8765)
args.add_argument("--data", default=str(ROOT / "data"), help="folder for ultron.json")
args.add_argument("--no-browser", action="store_true")
ARGS = args.parse_args()

HOST, PORT = "127.0.0.1", ARGS.port
DATA_DIR = Path(ARGS.data).resolve()
DATA_FILE = DATA_DIR / "ultron.json"
BACKUP_DIR = DATA_DIR / "backups"
ALLOWED_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
ALLOWED_ORIGINS = {f"http://{h}" for h in ALLOWED_HOSTS}
SAVE_LOCK = threading.Lock()  # one save at a time


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def safe_request(self):
        """Block requests from other websites (they could try to change your data)."""
        if self.headers.get("Host") not in ALLOWED_HOSTS:
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in ALLOWED_ORIGINS

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.safe_request():
            return self.send_error(403)
        if self.path.split("?")[0] == "/api/data":
            if not DATA_FILE.exists():
                return self.send_json(200, None)  # first start: no data yet
            return self.send_json(200, json.loads(DATA_FILE.read_text("utf-8")))
        if self.path.split("?")[0] == "/api/chat":
            return self.send_json(200, chat.status())
        if self.path.split("?")[0] == "/api/chat/preview":
            try:
                return self.send_json(200, chat.preview(DATA_DIR))
            except chat.ChatError as e:
                return self.send_json(500, {"error": str(e)})
        return super().do_GET()

    def do_POST(self):
        """Chat: one question in, one answer out. It never changes your data."""
        if not self.safe_request():
            return self.send_error(403)
        if self.path != "/api/chat":
            return self.send_error(404)
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.send_json(415, {"error": "send JSON"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_CHAT_BODY:
            return self.send_json(413, {"error": "The conversation is too long. Start a new chat."})
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send_json(400, {"error": "invalid JSON"})
        try:
            messages = body.get("messages") if isinstance(body, dict) else None
            return self.send_json(200, chat.ask(messages, DATA_DIR))
        except chat.ChatError as e:
            return self.send_json(502, {"error": str(e)})

    def do_PUT(self):
        if not self.safe_request():
            return self.send_error(403)
        if self.path != "/api/data":
            return self.send_error(404)
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.send_json(415, {"error": "send JSON"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self.send_json(413, {"error": "body too large or empty"})
        try:
            data = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send_json(400, {"error": "invalid JSON"})
        if not isinstance(data, dict):
            return self.send_json(400, {"error": "expected a JSON object"})

        with SAVE_LOCK:
            current = json.loads(DATA_FILE.read_text("utf-8")) if DATA_FILE.exists() else None
            current_rev = (current or {}).get("rev", 0)
            if data.get("rev", 0) != current_rev:
                # The page was based on an older version: refuse, and send the latest one.
                return self.send_json(409, {"error": "changed in another window", "data": current})
            data["rev"] = current_rev + 1

            DATA_DIR.mkdir(parents=True, exist_ok=True)
            if DATA_FILE.exists():  # keep the first version of each day as a backup
                BACKUP_DIR.mkdir(exist_ok=True)
                backup = BACKUP_DIR / f"ultron-{date.today().isoformat()}.json"
                if not backup.exists():
                    shutil.copy2(DATA_FILE, backup)
            tmp = DATA_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
            tmp.replace(DATA_FILE)  # replace in one step, so the file is never half-written
        return self.send_json(200, {"ok": True, "rev": data["rev"]})

    def log_message(self, fmt, *args):
        # Only print problems, not every request.
        if len(args) > 1 and str(args[1])[:1] in "45":
            super().log_message(fmt, *args)


def main():
    handler = partial(Handler, directory=str(APP_DIR))
    try:
        server = ThreadingHTTPServer((HOST, PORT), handler)
    except OSError:
        print(f"Port {PORT} is busy. Is Ultron already running? Open http://{HOST}:{PORT}")
        sys.exit(1)
    url = f"http://{HOST}:{PORT}"
    print(f"Ultron is running at {url}")
    print(f"Your data is saved in {DATA_FILE}")
    print("Close this window (or press Ctrl+C) to stop Ultron.")
    if not ARGS.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nUltron stopped.")


if __name__ == "__main__":
    main()
