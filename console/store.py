"""Every number the console shows, as SQL over the in-memory index of one log (see index.py)."""
from datetime import datetime, timedelta

from .index import RESOLVED, LogIndex
from .transcript import build_session, parse_json

LEVELS = ("info", "warning", "block")
BUCKETS = {   # bucket name -> (SQL label of a row, step, format of the label); weeks are labelled by their Monday
    "day": ("day", timedelta(days=1), "%Y-%m-%d"),
    "week": ("date(day, '-' || ((strftime('%w', day) + 6) % 7) || ' days')", timedelta(days=7), "%Y-%m-%d"),
    "hour": ("substr(ts, 1, 13) || ':00'", timedelta(hours=1), "%Y-%m-%dT%H:00"),
}
SUMS = """COUNT(*) AS calls, COUNT(DISTINCT session) AS sessions, COUNT(DISTINCT user) AS users,
    COALESCE(SUM(total_tokens), 0) AS tokens, COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
    COALESCE(SUM(completion_tokens), 0) AS completion_tokens, COALESCE(SUM(cost), 0) AS cost,
    COALESCE(SUM(1 - ok), 0) AS errors, COALESCE(SUM(fw = 'block'), 0) AS blocked"""


def level_rank(level):
    return LEVELS.index(level) + 1 if level in LEVELS else 0


def worst(levels):
    return max(levels, key=level_rank, default=None) or None


class Filters:
    """The filter every view shares: a date range, one user, one dept, system traffic on or off."""

    def __init__(self, query=None):
        get = lambda k: (query or {}).get(k) or None  # noqa: E731
        self.since, self.until = get("from"), get("to")   # YYYY-MM-DD, both inclusive
        self.user, self.dept = get("user"), get("dept")
        self.system = get("system") in ("1", "true", "yes")

    def where(self, *extra):
        """(SQL WHERE clause, arguments) for facts, sig or act. extra: (condition, value) pairs; None is skipped."""
        pairs = [("day >= ?", self.since), ("day <= ?", self.until), ("user = ?", self.user),
                 ("dept = ?", self.dept),
                 ("is_system <= ?", int(self.system)), *extra]
        pairs = [(sql, value) for sql, value in pairs if value is not None]
        return " WHERE " + " AND ".join(sql for sql, _ in pairs), [value for _, value in pairs]


class Store(LogIndex):
    # --- the log itself ---------------------------------------------------------------------------
    def meta(self):
        totals = self.q("SELECT MIN(day) AS first, MAX(day) AS last, COUNT(*) AS calls, COALESCE(SUM(is_system), 0) AS system_calls,"
                        " COUNT(DISTINCT user) AS users FROM facts")[0]
        return {"name": self.name, "path": self.path, "has_firewall": self.has_signals, "has_signals": self.has_signals,
                "has_actions": self.has_actions, "identity": self.identity_source(), **totals,
                "depts": [r["dept"] for r in self.q("SELECT DISTINCT dept FROM facts WHERE is_system = 0 ORDER BY dept")]}

    def identity_source(self):
        """Which header the users in this log came from (shown in the UI so nobody guesses)."""
        any_call = lambda condition: bool(self.q(f"SELECT 1 FROM main.calls WHERE {condition} LIMIT 1"))  # noqa: E731
        columns = self.columns["calls"]
        if "user" in columns and any_call("user != '' AND user != 'anonymous' AND user NOT LIKE 'key:%'"):
            return "X-Agent-User"
        if "labels" in columns and any_call("CASE WHEN json_valid(labels) THEN json_extract(labels, '$.user') END IS NOT NULL"):
            return "labels.user"
        if self.q("SELECT 1 FROM facts WHERE user LIKE 'key:%' LIMIT 1"):
            return "API key"
        return "X-Agent-Id"

    # --- all traffic, or one user's -----------------------------------------------------------------
    def overview(self, f, bucket="day"):
        where, args = f.where()
        by = lambda column: self.q(f"SELECT {column}, {SUMS} FROM facts{where} GROUP BY {column} ORDER BY calls DESC", args)  # noqa: E731
        return {"totals": self.totals(f), "series": self.series(f, bucket), "users": self.users(f), "depts": by("dept"),
                "models": by("model"), "heatmap": self.heatmap(f)}

    def totals(self, f):
        where, args = f.where()
        t = self.q(f"SELECT {SUMS}, COUNT(DISTINCT day) AS days, MIN(day) AS first, MAX(day) AS last,"
                   f" CAST(AVG(duration_ms) AS INTEGER) AS avg_ms FROM facts{where}", args)[0]
        t["blocked_calls"] = t.pop("blocked")
        times = [r["ms"] for r in self.q(f"SELECT duration_ms AS ms FROM facts{where} AND duration_ms IS NOT NULL ORDER BY 1", args)]
        t["p50_ms"], t["p95_ms"] = (times[int(q * (len(times) - 1))] if times else None for q in (0.5, 0.95))
        t["firewall"] = self.findings_by("''", f).get("", {})
        return t

    def findings_by(self, expression, f):
        """Firewall findings counted by level, grouped by an SQL expression: {key: {level: n}}."""
        where, args = f.where()
        out = {}
        for r in self.q(f"SELECT {expression} AS key, level, COUNT(*) AS n FROM sig{where} GROUP BY 1, 2", args):
            out.setdefault(r["key"], {})[r["level"]] = r["n"]
        return out

    def series(self, f, bucket="day"):
        """Per bucket: the SUMS plus findings by level. Empty buckets inside the range are zeros, so the axis is honest."""
        label, step, fmt = BUCKETS.get(bucket, BUCKETS["day"])
        where, args = f.where()
        rows = {r["bucket"]: r for r in self.q(f"SELECT {label} AS bucket, {SUMS} FROM facts{where} GROUP BY 1 ORDER BY 1", args)}
        if not rows:
            return []
        findings = self.findings_by(label, f)
        zero = dict.fromkeys(next(iter(rows.values())), 0)
        at, end, out = datetime.strptime(min(rows), fmt), datetime.strptime(max(rows), fmt), []
        while at <= end:
            key = at.strftime(fmt)
            out.append({**zero, **rows.get(key, {}), "bucket": key, **dict.fromkeys(LEVELS, 0), **findings.get(key, {})})
            at += step
        return out

    def heatmap(self, f):
        """Calls by weekday (0 = Monday) and hour of day."""
        where, args = f.where()
        return self.q(f"SELECT dow, hour, COUNT(*) AS calls FROM facts{where} GROUP BY dow, hour", args)

    def users(self, f):
        where, args = f.where()
        rows = self.q(f"""SELECT user, MAX(dept) AS dept, GROUP_CONCAT(DISTINCT agent) AS agents, {SUMS},
                COUNT(DISTINCT day) AS active_days, MIN(ts) AS first_seen, MAX(ts) AS last_seen,
                GROUP_CONCAT(DISTINCT fw) AS levels, MAX(is_system) AS is_system
                FROM facts{where} GROUP BY user ORDER BY calls DESC""", args)
        findings, by_day = self.findings_by("user", f), {}
        for r in self.q(f"SELECT user, day, COUNT(*) AS n FROM facts{where} GROUP BY user, day", args):
            by_day.setdefault(r["user"], {})[r["day"]] = r["n"]
        for r in rows:
            r["firewall"] = findings.get(r["user"], {})
            r["max_level"] = worst([*(r.pop("levels") or "").split(","), *r["firewall"]])
            r["by_day"] = by_day[r["user"]]
        return rows

    def user(self, user, f, bucket="day"):
        f.user = user
        d = self.overview(f, bucket)
        if not d["users"]:
            return None
        return {"user": d["users"][0], "totals": d["totals"], "series": d["series"], "heatmap": d["heatmap"],
                "models": d["models"], "sessions": self.sessions(f), "tools": self.tool_usage(f)}

    def tool_usage(self, f):
        """Which tools the LLM asked the agents to call."""
        self.index_messages()
        where, args = f.where()
        return self.q(f"""SELECT tool, COUNT(*) AS calls FROM asked WHERE call_id IN (SELECT id FROM facts{where})
                          GROUP BY tool ORDER BY calls DESC, tool""", args)

    # --- sessions -----------------------------------------------------------------------------------
    def sessions(self, f, level=None, limit=5000):
        """Newest first. Title: labels.title if the client sent one, else the first user message."""
        self.index_messages()
        where, args = f.where()
        rows = self.q(f"""SELECT session, user, MAX(dept) AS dept, GROUP_CONCAT(DISTINCT agent) AS agents, MIN(ts) AS started,
                MAX(ts) AS ended, {SUMS}, SUM(duration_ms) AS llm_ms, MIN(id) AS first_call, GROUP_CONCAT(DISTINCT fw) AS levels,
                COALESCE(MAX(title), (SELECT text FROM msg WHERE msg.session = facts.session AND role = 'user' ORDER BY id LIMIT 1)) AS title
                FROM facts{where} GROUP BY session ORDER BY started DESC, first_call DESC""", args)
        findings = {}
        for r in self.q("SELECT session, level, COUNT(*) AS n FROM sig GROUP BY session, level"):
            findings.setdefault(r["session"], {})[r["level"]] = r["n"]
        for r in rows:
            del r["sessions"], r["users"]   # always 1 here
            r["title"] = (r["title"] or "").strip().replace("\n", " ")[:120] or None
            r["firewall"] = findings.get(r["session"], {})
            r["max_level"] = worst([*(r.pop("levels") or "").split(","), *r["firewall"]])
        return [r for r in rows if level_rank(r["max_level"]) >= level_rank(level)][:limit]

    def session(self, session):
        calls = self.calls_of(session)
        if not calls:
            return None
        return build_session(session, calls, self.q("SELECT * FROM sig WHERE session = ? ORDER BY id", (session,)),
                             self.q("SELECT * FROM act WHERE session = ? ORDER BY id", (session,)))

    def call(self, call_id):
        """One raw row of the log, with its JSON columns parsed."""
        rows = self.q(f"SELECT {RESOLVED}, f.session AS session_key, c.* FROM facts f JOIN main.calls c ON c.id = f.id"
                      " WHERE f.id = ?", (call_id,))
        if not rows:
            return None
        parsed = {k: parse_json(rows[0].get(k)) for k in ("request", "response", "usage", "labels", "error") if k in rows[0]}
        return {**rows[0], **parsed, "signals": self.q("SELECT * FROM sig WHERE call_id = ?", (call_id,))}

    # --- the other views ------------------------------------------------------------------------------
    def firewall(self, f, level=None, topic=None, limit=1000):
        """Findings, newest first, the counts the firewall page charts, and the admin actions."""
        if not self.has_signals:
            return {"enabled": False, "events": [], "topics": [], "actions": []}
        where, args = f.where(("level = ?", level), ("topic = ?", topic))
        actions_where, actions_args = f.where()
        return {
            "enabled": True,
            "events": self.q(f"SELECT * FROM sig{where} ORDER BY ts DESC, id DESC LIMIT ?", [*args, limit]),
            "topics": self.q(f"SELECT topic, level, COUNT(*) AS n, COUNT(DISTINCT user) AS users FROM sig{where} GROUP BY topic, level", args),
            "detectors": self.q(f"SELECT detector, level, COUNT(*) AS n FROM sig{where} GROUP BY detector, level", args),
            "actions": self.q(f"SELECT * FROM act{actions_where} ORDER BY ts DESC, id DESC LIMIT ?", [*actions_args, limit]),
        }

    def galaxy(self, f):
        """Compact nodes for the 3D view: users and their sessions (calls load on demand)."""
        pick = lambda row, keys: {k: row[k] for k in keys}  # noqa: E731
        return {"users": [pick(u, ("user", "dept", "calls", "sessions", "tokens", "max_level", "is_system")) for u in self.users(f)],
                "sessions": [pick(s, ("session", "user", "dept", "calls", "tokens", "max_level", "started", "title")) for s in self.sessions(f)]}

    def search(self, text, f, limit=100):
        """Sessions whose messages contain `text` (any case): one hit each, at the message where it first appears."""
        self.index_messages()
        where, args = f.where()
        rows = self.q(f"""SELECT f.id, f.ts, f.user, f.session, f.fw, m.role, m.text, COUNT(*) AS hits, MIN(m.id) AS first_hit
                          FROM (SELECT * FROM facts{where}) f JOIN msg m ON m.call_id = f.id
                          WHERE instr(m.lower, ?) GROUP BY f.session ORDER BY f.id DESC LIMIT ?""", [*args, text.lower(), limit])
        for r in rows:
            message = r.pop("text")
            at = max(0, message.lower().find(text.lower()) - 80)
            r["snippet"] = ("…" if at else "") + message[at: at + 160 + len(text)].replace("\n", " ")
            del r["first_hit"]
        return rows

    def compare(self, a, b):
        """Two filters side by side (this week vs last, one user vs another): totals, daily series and what moved."""
        sides = (a, b)

        def movers(rows_of, key, value):
            found = [{r[key]: r[value] for r in rows_of(f)} for f in sides]
            both = [{"key": k, "a": found[0].get(k, 0), "b": found[1].get(k, 0)} for k in {**found[0], **found[1]}]
            return sorted(both, key=lambda r: (-abs(r["b"] - r["a"]), str(r["key"])))

        def grouped(table, column):
            def rows(f):
                where, args = f.where()
                return self.q(f"SELECT {column} AS key, COUNT(*) AS n FROM {table}{where} GROUP BY 1", args)
            return rows
        return {"a": {"totals": self.totals(a), "series": self.series(a)}, "b": {"totals": self.totals(b), "series": self.series(b)},
                "users": movers(grouped("facts", "user"), "key", "n"), "tools": movers(self.tool_usage, "tool", "calls"),
                "models": movers(grouped("facts", "model"), "key", "n"), "topics": movers(grouped("sig", "topic"), "key", "n")}
