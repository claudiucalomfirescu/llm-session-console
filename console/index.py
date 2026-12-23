"""Opens one proxy log (SQLite) read-only and keeps a light in-memory index of it.

The log is written by the proxy (llm-proxy-log or llm-proxy-firewall) and never by us: the file is opened
with `mode=ro` and everything below lives in SQLite TEMP tables of that connection.

    facts   one row per call: who, when, tokens, cost, latency, firewall level. Charts and tables read
            only this, never the big request/response JSON.
    msg     every message of every session once, for search and session titles (built on first use).
    asked   every tool call the LLM made (built together with msg).
    sig     firewall findings, act = admin actions, each with its user resolved (firewall logs only).

Who is the "user" of a call (SPEC §3.3): calls.user (X-Agent-User, or the proxy's own "key:<hash>"
fallback), else labels.user, else "key:" + key_id, else agent (X-Agent-Id), else "anonymous".
"""
import json
import os
import sqlite3
import threading

from .transcript import parse_json, text_of, tool_calls_of, tool_name, walk

SYSTEM_AGENTS = tuple(a.strip() for a in os.environ.get("CONSOLE_SYSTEM_AGENTS", "firewall,console-").split(",") if a.strip())

# Put before c.*: when two columns share a name, a row's value is the first one, i.e. the resolved one.
RESOLVED = "f.user, f.dept, f.prompt_tokens, f.completion_tokens, f.total_tokens, f.cost"

TABLES = """
CREATE TEMP TABLE facts (id INTEGER PRIMARY KEY, ts TEXT, day TEXT, hour INTEGER, dow INTEGER, user TEXT, dept TEXT,
    agent TEXT, session TEXT, title TEXT, ok INTEGER, model TEXT, duration_ms INTEGER, prompt_tokens INTEGER,
    completion_tokens INTEGER, total_tokens INTEGER, cost REAL, fw TEXT, is_system INTEGER);
CREATE INDEX temp.facts_user ON facts(user);
CREATE INDEX temp.facts_session ON facts(session);
CREATE INDEX temp.facts_day ON facts(day);
CREATE TEMP TABLE msg (id INTEGER PRIMARY KEY, session TEXT, call_id INTEGER, role TEXT, text TEXT, lower TEXT);
CREATE INDEX temp.msg_session ON msg(session);
CREATE TEMP TABLE asked (session TEXT, call_id INTEGER, tool TEXT);
CREATE INDEX temp.asked_session ON asked(session);
CREATE TEMP TABLE sig (id INTEGER PRIMARY KEY, ts TEXT, day TEXT, session TEXT, user TEXT, dept TEXT, call_id INTEGER, turn INTEGER,
    direction TEXT, level TEXT, topic TEXT, detector TEXT, rule TEXT, matched TEXT, rationale TEXT, confidence REAL,
    excerpt TEXT, ref TEXT, is_system INTEGER);
CREATE TEMP TABLE act (id INTEGER PRIMARY KEY, ts TEXT, day TEXT, session TEXT, user TEXT, dept TEXT, call_id INTEGER, actor TEXT,
    action TEXT, topic TEXT, reason TEXT, ref TEXT, is_system INTEGER);
"""


def is_system(agent, user):
    """Infrastructure traffic (the firewall's own classifier calls), not somebody's work."""
    return any(name == a or (a.endswith("-") and name.startswith(a)) for a in SYSTEM_AGENTS for name in (agent or "", user or ""))


def readable(text):
    """JSON text with its \\u00e9 escapes undone, so searching for "é" or "€" finds tool results too."""
    if isinstance(text, str) and text[:1] in ("{", "["):
        data = parse_json(text)
        return text if data is text else json.dumps(data, ensure_ascii=False)
    return text if isinstance(text, str) else json.dumps(text, ensure_ascii=False) if text else ""


class LogIndex:
    def __init__(self, path):
        self.path = path
        self.name = os.path.splitext(os.path.basename(path))[0]
        self.lock = threading.RLock()         # one SQLite connection, shared by the server's threads
        self.index_lock = threading.Lock()    # one thread at a time builds msg / asked
        self._open()

    def _open(self):
        if not os.path.exists(self.path):
            raise FileNotFoundError(self.path)
        # autocommit: never hold a read transaction open, or the proxy could not write while we run
        self.db = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.create_function("is_system", 2, is_system, deterministic=True)
        self.columns = {t: {r[1] for r in self.db.execute(f"PRAGMA table_info({t})")} for t in ("calls", "signals", "admin_actions")}
        if not self.columns["calls"]:
            raise ValueError(f"{self.path}: no `calls` table, not a proxy log")
        self.has_signals, self.has_actions = bool(self.columns["signals"]), bool(self.columns["admin_actions"])
        self.db.executescript(TABLES)
        self.inode, self.version = os.stat(self.path).st_ino, None
        self.last_id = self.indexed_id = 0
        self.refresh()

    def q(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, args)]

    # --- loading ----------------------------------------------------------------------------------
    def refresh_if_changed(self):
        """Pick up what the proxy wrote since the last request; start over if the file was replaced."""
        with self.lock:
            if os.path.exists(self.path) and os.stat(self.path).st_ino != self.inode:
                self.db.close()
                self._open()
            elif self.db.execute("PRAGMA data_version").fetchone()[0] != self.version:
                self.refresh()

    def refresh(self):
        """Index the calls written since the last refresh; returns how many."""
        with self.lock:
            self.version = self.db.execute("PRAGMA data_version").fetchone()[0]
            col = lambda name: name if name in self.columns["calls"] else "NULL"  # noqa: E731
            text = lambda name: f"NULLIF({col(name)}, '')"                        # noqa: E731
            from_json = lambda column, key: (                                     # noqa: E731
                f"CASE WHEN json_valid({col(column)}) THEN json_extract({col(column)}, '$.{key}') END")
            tokens = lambda name: f"COALESCE({col(name)}, {from_json('usage', name)}, 0)"  # noqa: E731
            user = f"COALESCE({text('user')}, {from_json('labels', 'user')}, 'key:' || {text('key_id')}, {text('agent')}, 'anonymous')"
            added = self.db.execute(f"""
                INSERT INTO facts
                SELECT id, ts, day, CAST(substr(ts, 12, 2) AS INTEGER), (strftime('%w', day) + 6) % 7, user, dept, agent,
                       COALESCE(session, user || '@' || day),   -- no X-Session-Id: one session per user per day
                       title, ok, model, duration_ms, pt, ct, COALESCE(NULLIF(tt, 0), pt + ct), cost, fw, is_system(agent, user)
                FROM (SELECT id, COALESCE(ts, '') AS ts, substr(ts, 1, 10) AS day, CAST({user} AS TEXT) AS user,
                             COALESCE({text('dept')}, {from_json('labels', 'dept')}, {from_json('labels', 'department')}, '(none)') AS dept,
                             COALESCE({col('agent')}, '') AS agent, {text('session')} AS session, {from_json('labels', 'title')} AS title,
                             COALESCE({col('status')}, 0) < 400 AND {text('error')} IS NULL AS ok,
                             COALESCE({text('upstream_model')}, {text('model')}, '?') AS model, {col('duration_ms')} AS duration_ms,
                             {tokens('prompt_tokens')} AS pt, {tokens('completion_tokens')} AS ct, {tokens('total_tokens')} AS tt,
                             COALESCE({col('cost_usd')}, {from_json('usage', 'cost')}, 0) AS cost, {col('firewall_level')} AS fw
                      FROM main.calls WHERE id > ? ORDER BY id)""", (self.last_id,)).rowcount
            self.last_id = self.db.execute("SELECT COALESCE(MAX(id), 0) FROM facts").fetchone()[0]
            self._load_firewall()
            return added

    def _load_firewall(self):
        """Findings and admin actions are few: reload them whole, giving each the user of its call or session."""
        def load(target, source, columns):
            def resolved(column):
                own = f"NULLIF(x.{column}, '')" if column in self.columns[source] else "NULL"
                return (f"COALESCE({own}, (SELECT {column} FROM facts WHERE id = x.call_id),"
                        f" (SELECT {column} FROM facts WHERE session = x.session LIMIT 1))")
            self.db.execute(f"DELETE FROM {target}")
            self.db.execute(f"""INSERT INTO {target} (id, ts, day, session, user, dept, call_id, {columns}, is_system)
                SELECT id, ts, substr(ts, 1, 10), session, COALESCE({resolved('user')}, agent), {resolved('dept')}, call_id, {columns},
                       COALESCE((SELECT is_system FROM facts WHERE session = x.session LIMIT 1), 0)
                FROM main.{source} x""")
        if self.has_signals:
            load("sig", "signals", "turn, direction, level, topic, detector, rule, matched, rationale, confidence, excerpt, ref")
        if self.has_actions:
            load("act", "admin_actions", "actor, action, topic, reason, ref")

    def calls_of(self, session):
        """The raw rows of one session, with the resolved user, dept, tokens and cost."""
        return self.q(f"SELECT {RESOLVED}, c.* FROM facts f JOIN main.calls c ON c.id = f.id WHERE f.session = ? ORDER BY f.id", (session,))

    def index_messages(self):
        """Store each message once. A request repeats its whole history, so searching the raw log would
        return every later call too, and would match words of the tool list the client sends each time."""
        with self.index_lock:
            last = self.last_id
            for row in self.q("SELECT DISTINCT session FROM facts WHERE id > ?", (self.indexed_id,)):
                session, messages, asked = row["session"], [], []
                for call, _, added, response in walk(self.calls_of(session)):
                    for m in added + [response.get("message") or {}]:
                        parts = [readable(text_of(m.get("content")))]
                        parts += [f"{tool_name(tc)} {readable((tc.get('function') or {}).get('arguments'))}" for tc in tool_calls_of(m)]
                        text = "\n".join(p for p in parts if p)
                        if text:
                            messages.append((session, call["id"], m.get("role"), text, text.lower()))
                    asked += [(session, call["id"], tool_name(tc)) for tc in tool_calls_of(response.get("message"))]
                with self.lock:
                    self.db.execute("DELETE FROM msg WHERE session = ?", (session,))
                    self.db.execute("DELETE FROM asked WHERE session = ?", (session,))
                    self.db.executemany("INSERT INTO msg (session, call_id, role, text, lower) VALUES (?, ?, ?, ?, ?)", messages)
                    self.db.executemany("INSERT INTO asked VALUES (?, ?, ?)", asked)
            self.indexed_id = last
