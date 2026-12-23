"""Local web server: the UI in web/ and a read-only JSON API over one or more proxy logs.

    python3 -m console                         # the bundled demo logs (demo/data/*.db.xz, unpacked on first run)
    python3 -m console --db ~/proxy/logs/proxy.db --db other.db --port 8095

Every API call takes ?db=<log-name> (default: the first log) and the shared filters
?from=YYYY-MM-DD&to=YYYY-MM-DD&user=&dept=&system=0|1. Tables also come as CSV with &format=csv.
See blueprint/SPEC.md §3 for the endpoint list. Proxy logs hold whole conversations, so the server
binds 127.0.0.1 and answers only requests addressed to this machine.
"""
import argparse
import csv
import io
import json
import lzma
import os
import shutil
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from .store import LEVELS, Filters, Store

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
SAMPLES = os.path.join(ROOT, "demo", "data")
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".svg": "image/svg+xml", ".png": "image/png"}
LOCAL = ("127.0.0.1", "localhost", "[::1]", "::1")


# --- the logs being served --------------------------------------------------------------------------
def unpack_samples(folder=SAMPLES):
    """demo/data/x.db.xz -> demo/data/.cache/x.db (once; again when the .xz is newer). Largest log first."""
    out, cache = [], os.path.join(folder, ".cache")
    for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        if not name.endswith(".db.xz"):
            continue
        src, dst = os.path.join(folder, name), os.path.join(cache, name[:-3])
        if not os.path.exists(dst) or os.path.getmtime(dst) < os.path.getmtime(src):
            os.makedirs(cache, exist_ok=True)
            with lzma.open(src) as packed, open(dst + ".tmp", "wb") as unpacked:
                shutil.copyfileobj(packed, unpacked)
            os.replace(dst + ".tmp", dst)
        out.append(dst)
    return sorted(out, key=os.path.getsize, reverse=True)


class Logs:
    """The open logs, by name. The first one is the default."""

    def __init__(self, paths):
        self.stores = {}
        stems = [Path(p).stem for p in paths]
        for path in paths:
            store = Store(path)
            if stems.count(store.name) > 1:   # two files called proxy.db: say whose, "llm-proxy-log/proxy"
                folder = Path(path).resolve().parent
                store.name = f"{(folder.parent if folder.name == 'logs' else folder).name}/{store.name}"
            while store.name in self.stores:
                store.name += "+"
            self.stores[store.name] = store

    def get(self, name=None):
        store = self.stores.get(name) if name else next(iter(self.stores.values()))
        if store:
            store.refresh_if_changed()
        return store

    def list(self):
        return [s.meta() for s in self.stores.values()]

    def warm_up(self):
        """Index the messages in the background, so the first search or session list does not wait for it."""
        for store in self.stores.values():
            store.index_messages()


# --- API routes: name -> function(store, argument in the path, filters, query) ------------------------
def compare(store, _, f, q):
    """The shared filters are side A; the same names with a vs_ prefix replace them on side B (vs_user=* is everyone)."""
    other = {**q, **{k: q["vs_" + k].replace("*", "") for k in ("from", "to", "user", "dept") if "vs_" + k in q}}
    return store.compare(f, Filters(other))


ROUTES = {
    "meta": lambda s, arg, f, q: s.meta(),
    "overview": lambda s, arg, f, q: s.overview(f, q.get("bucket", "day")),
    "users": lambda s, arg, f, q: s.users(f),
    "user": lambda s, arg, f, q: s.user(arg, f, q.get("bucket", "day")),
    "sessions": lambda s, arg, f, q: s.sessions(f, q.get("level")),
    "session": lambda s, arg, f, q: s.session(arg),
    "call": lambda s, arg, f, q: s.call(arg),
    "firewall": lambda s, arg, f, q: s.firewall(f, q.get("level"), q.get("topic")),
    "galaxy": lambda s, arg, f, q: s.galaxy(f),
    "search": lambda s, arg, f, q: s.search(q["q"], f) if len(q.get("q", "")) >= 2 else [],
    "compare": compare,
}


def to_csv(rows):
    """Rows as CSV for a spreadsheet: firewall counts get a column per level, text cannot become a formula."""
    flat = []
    for r in rows:
        r = {k: v for k, v in r.items() if k != "by_day"}
        if isinstance(r.get("firewall"), dict):
            r.update({f"firewall_{level}": r["firewall"].get(level, 0) for level in LEVELS})
            del r["firewall"]
        flat.append({k: "'" + v if isinstance(v, str) and v[:1] in ("=", "+", "-", "@") else v for k, v in r.items()})
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=list(flat[0]) if flat else [], lineterminator="\n")
    writer.writeheader()
    writer.writerows(flat)
    return out.getvalue()


def make_handler(logs, any_host=False):
    class Handler(BaseHTTPRequestHandler):
        def log_request(self, code="-", size="-"):
            """Quiet: only errors reach the terminal (log_error)."""

        def do_GET(self):
            try:
                self.answer()
            except ConnectionError:
                pass   # the browser moved on before we finished
            except Exception as e:  # noqa: BLE001
                self.log_error("%s: %s: %s", self.path, type(e).__name__, e)
                self.send_json({"error": f"{type(e).__name__}: {e}"}, 500)

        def answer(self):
            # a web page that points its own domain at 127.0.0.1 must not be able to read the log
            host = self.headers.get("Host", "").rsplit(":", 1)[0] if self.headers.get("Host", "")[-1:] != "]" else self.headers["Host"]
            if not any_host and host not in LOCAL:
                return self.send_json({"error": f"unknown host {host!r}"}, 403)
            url = urlsplit(self.path)
            if url.path.startswith("/api/"):
                return self.api(url.path[5:].strip("/"), {k: v[0] for k, v in parse_qs(url.query).items()})
            return self.static(url.path)

        def api(self, path, q):
            if path == "dbs":
                return self.send_json({"dbs": logs.list()})
            name, _, arg = path.partition("/")
            store = logs.get(q.get("db"))
            if store is None or name not in ROUTES:
                return self.send_json({"error": "unknown endpoint" if store else "unknown db"}, 404)
            data = ROUTES[name](store, unquote(arg), Filters(q), q)
            if data is None:
                return self.send_json({"error": "not found"}, 404)
            if q.get("format") == "csv":
                rows = data["events"] if name == "firewall" else data
                if not isinstance(rows, list):
                    return self.send_json({"error": f"{name} is not a table"}, 400)
                return self.send(200, "text/csv; charset=utf-8", to_csv(rows).encode(),
                                 {"Content-Disposition": f'attachment; filename="{name}.csv"'})
            return self.send_json(data)

        def static(self, path):
            full = os.path.normpath(os.path.join(WEB, path.lstrip("/") or "index.html"))
            if not full.startswith(WEB + os.sep) or not os.path.isfile(full):
                return self.send(404, "text/plain", b"not found")
            with open(full, "rb") as fh:
                return self.send(200, TYPES.get(os.path.splitext(full)[1], "application/octet-stream"), fh.read())

        def send_json(self, data, status=200):
            self.send(status, "application/json", json.dumps(data, default=str).encode())

        def send(self, status, kind, body, headers=None):
            self.send_response(status)
            for k, v in {"Content-Type": kind, "Content-Length": len(body), "Cache-Control": "no-store", **(headers or {})}.items():
                self.send_header(k, str(v))
            self.end_headers()
            self.wfile.write(body)

    return Handler


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python3 -m console", description="LLM session console: drill into a proxy log")
    ap.add_argument("--db", action="append", help="proxy log (SQLite); repeat for several. Default: the bundled demo logs")
    ap.add_argument("--port", type=int, default=int(os.environ.get("CONSOLE_PORT", 8095)))
    ap.add_argument("--host", default="127.0.0.1", help="anything else exposes whole conversations to your network")
    a = ap.parse_args(argv)
    started = time.time()
    paths = a.db or unpack_samples()
    if not paths:
        sys.exit("no --db given and no demo logs found in demo/data/")
    try:
        logs = Logs(paths)
    except (FileNotFoundError, ValueError) as e:
        sys.exit(f"cannot open log: {e}")
    for m in logs.list():
        print(f"  {m['name']:<28} {m['calls']:>6} calls  {m['users']:>3} users  {m['first']} .. {m['last']}"
              f"  firewall={'yes' if m['has_signals'] else 'no'}  users from {m['identity']}")
    try:
        server = ThreadingHTTPServer((a.host, a.port), make_handler(logs, any_host=a.host not in LOCAL))
    except OSError as e:
        sys.exit(f"cannot listen on {a.host}:{a.port}: {e.strerror}. Choose another port with --port.")
    threading.Thread(target=logs.warm_up, daemon=True).start()
    print(f"loaded in {time.time() - started:.1f}s · console on http://{a.host}:{a.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
