# Architecture · llm-session-console

## Component diagram
```mermaid
flowchart LR
  P[LLM proxy<br/>llm-proxy-log / -firewall] -- appends --> L[(proxy log<br/>SQLite: calls · signals · admin_actions)]
  D[(demo/data/*.db.xz)] -- unpack once --> L2[(demo/data/.cache/*.db)]
  subgraph S["python3 -m console (127.0.0.1:8095)"]
    ST[C-01 index + store<br/>read-only connection<br/>in-memory facts and messages] --> TR[C-02 transcript]
    ST --> SV[C-03 server<br/>JSON API + static files]
    TR --> SV
  end
  L -- mode=ro --> ST
  L2 -- mode=ro --> ST
  SV -- /api/* --> UI[C-04 drill-down UI<br/>web/app.js + views/]
  SV -- /api/galaxy, /api/session --> G[C-05 galaxy<br/>web/galaxy.js + vendored Three.js]
  UI <--> G
```

## Runtime
| Process | Command | Port / file | Env |
|---|---|---|---|
| console | `python3 -m console [--db PATH]…` | `127.0.0.1:8095`; reads the logs, writes only `demo/data/.cache/` | `CONSOLE_PORT`, `CONSOLE_SYSTEM_AGENTS` |
| live replay (demo only) | `python3 demo/live_replay.py --speed 20` | writes `demo/data/.cache/live.db` | — |
| sample builder (maintainers) | `python3 tools/make_samples.py DAY1.db DAY2.db` | writes `demo/data/*.db.xz` | — |

No third-party Python packages. The browser loads only files from `web/` (Three.js r170 is in
`web/vendor/`, MIT licence).

## How a request flows
1. On start, `LogIndex` opens each log with `file:…?mode=ro` in autocommit mode, detects tables and
   columns, and copies the light columns of every call into an in-memory `facts` table (user, dept,
   session, day, hour, tokens, cost, firewall level, system flag) using the identity rules of SPEC §3.3.
   `signals` and `admin_actions` are copied into `sig` / `act` with the user resolved. A background
   thread then stores every message once in `msg` and every tool call in `asked`.
2. Each API request first asks SQLite whether the file changed (`PRAGMA data_version`); if so, only rows
   with `id > last_id` are added (R-016). A different inode means the log was replaced: start over.
3. Aggregates are SQL over those tables, never over the big JSON columns. Only `session` and `call` read
   `request` / `response`.
4. `transcript.walk` goes through a session's calls in order. Because each request repeats the whole
   conversation, it compares the request's messages with the previous request plus its answer and keeps
   only what is new. `build_session` turns that into steps, and `pair_tool_results` puts each tool result
   (sent in call N+1) under the tool call that asked for it (in call N's answer). The message index is
   built from the same walk, so search and the session view always agree.
5. The UI is a hash router (`#/u/<user>?from=…`). Filters live in the URL, so the breadcrumb and the
   browser's back button are the drill-up. A response that arrives after the user moved on is dropped.
6. The session page draws a strip of its calls (`charts.js: waterfall`) and marks every message, tool
   card and finding block with `data-beat`; replay hides them and reveals them one by one, moving the
   strip's playhead.
7. Every five seconds the page asks `/api/meta` whether there are more calls than it shows, and offers
   to redraw. The galaxy is loaded on demand and torn down when you leave it.

## Data model
The log schema is the owners' (`K-log-schema@1/@2`, SPEC §3). The console's own tables live only in memory:

| Table | One row per | Columns |
|---|---|---|
| `facts` | call | id, ts, day, hour, dow, user, dept, agent, session, title, ok, model, duration_ms, prompt_tokens, completion_tokens, total_tokens, cost, fw, is_system |
| `msg` | message, once | id, session, call_id, role, text, lower |
| `asked` | tool call | session, call_id, tool |
| `sig` | finding | signals + day, resolved user and dept, is_system |
| `act` | admin action | admin_actions + day, resolved user and dept, is_system |

## Requirement → code map
| R-id | Where |
|---|---|
| R-001, R-002 | `console/index.py: LogIndex._open` (mode=ro, autocommit, column detection) |
| R-003, R-004, R-015, R-017 | `console/index.py: LogIndex.refresh, is_system`; `console/store.py: Store.identity_source` |
| R-005…R-009, R-012, R-013 | `console/store.py`: `Filters.where` and the `Store` method named after the endpoint |
| R-010, R-025, R-103 | `console/transcript.py: walk, new_messages, build_session, pair_tool_results, parse_response` |
| R-011 | `console/store.py: Store.call` |
| R-014 | `console/index.py: LogIndex.index_messages`; `console/store.py: Store.search`; `web/views/lists.js` |
| R-016 | `console/index.py: LogIndex.refresh_if_changed`; `web/app.js` (live) |
| R-018, R-020 | `console/server.py: unpack_samples, Logs, main` |
| R-019 | `console/server.py: make_handler` |
| R-021, R-024, R-028 | `web/app.js` (router, breadcrumb); `web/views/traffic.js` |
| R-012, R-023 | `web/views/firewall.js` |
| R-022 | `web/galaxy.js: mount` |
| R-026, R-029, R-032 | `web/views/session.js`; `web/charts.js: waterfall` |
| R-027 | `web/views/replay.js` |
| R-030 | `console/store.py: Store.compare`; `web/views/compare.js` |
| R-031 | `console/server.py: to_csv`; `web/export.js` |
| R-101 | `facts` and `msg`; aggregates never parse JSON |
| R-104 | `web/app.css` tokens + `prefers-color-scheme`; `web/ui.js: smooth`; `web/galaxy.js: reduced` |

## Extension points
- **New view:** a module in `web/views/` and one line in `ROUTES` of `web/app.js`; a new endpoint is a
  `Store` method and one line in `ROUTES` of `console/server.py`.
- **New chart metric:** add a key to `series` in `store.py` and to `keys` in `views/traffic.js: seriesChart`.
- **New identity source:** extend the COALESCE chain in `LogIndex.refresh` and SPEC §3.3.
- **New log table** (e.g. tool executions): detect it in `LogIndex._open`, load it like `sig`, attach
  it in `transcript.build_session`.
- **Another 3D mapping:** `galaxy.js` only needs `/api/galaxy` and `/api/session/<id>`.
