# llm-session-console

> Drill down into and replay LLM agent sessions.

<p align="center"><img src="explainers/tour.webp" alt="A real drill-down in the console: from four weeks of traffic to one day, one session, its replay, and the blocked message, ending on the comparison of two weeks" width="100%"></p>

An LLM proxy that logs your agents writes one row per HTTP call, and every row repeats the whole
conversation so far. The log is complete and unreadable. This console opens it **read-only** and
answers what people actually ask: who uses the LLM, for what, how much, when, and what did the
firewall catch.

**All traffic → one day → one user → one session → one call → the words the firewall matched.**

## Try it: one minute, no API key, nothing to install
```bash
git clone https://github.com/claudiucalomfirescu/llm-session-console
cd llm-session-console
python3 -m console              # Python 3.10+, standard library only
# open http://127.0.0.1:8095/
```
Five logs are included, most of them from the AI employees of a
[simulated car dealership](https://github.com/claudiucalomfirescu/vxc-motors-sim). The one that opens first covers four
weeks and 4,409 LLM calls: two days recorded live, and earlier days filled with copies of those real sessions, so
that the charts have a history to show. [demo/DEMO.md](demo/DEMO.md) says what each log is and walks through them in ten steps.

> [!IMPORTANT]
> **This repo publishes the blueprint, not just the code.** Most projects share only their code.
> This one also ships, in [`blueprint/`](blueprint/), the goal, the full specification, the
> architecture, every design decision and the ordered prompts an LLM followed to build it. Code is
> written by today's models and ages with them; the blueprint does not. When a more capable model
> arrives, anyone can hand it the blueprint, regenerate this project from scratch (in this language
> or another) and prove the result with the same tests and recorded demo data.
> [How to rebuild it ↓](#rebuild-it-from-the-blueprint)

## What you can do with it

| | |
|---|---|
| **See a day at a glance.** One row per user, one bar per session, red and amber where the firewall flagged it. Click a bar to open the session. <br><br><img src="explainers/img/day-timeline.png" alt="Day timeline: users as rows, sessions as bars coloured by firewall level"> | **Read a session as a conversation.** Each tool call is one card with its arguments and the result the agent sent back. The LLM's reasoning is there when the log has it. <br><br><img src="explainers/img/tool-cards.png" alt="Session view with tool call cards and their results"> |
| **See why the firewall stepped in.** The matched words are highlighted inside the message, and the reply the proxy gave in the LLM's place is marked. <br><br><img src="explainers/img/blocked-call.png" alt="A blocked call with the matched words highlighted"> | **Replay it.** Play any session message by message. Space, ← → and a scrubber control it, and a `&replay=1` link shares it. <br><br><img src="explainers/img/replay.png" alt="A session being replayed with the toolbar at the bottom"> |
| **Compare two periods or two users.** This week against last, or one agent against everyone: totals, day by day, and which users, tools and topics moved most. <br><br><img src="explainers/img/compare.png" alt="Two weeks compared: a table of totals with the change, and two lines day by day"> | **Fly through it.** The same hierarchy in 3D: users are stars, sessions are planets, calls are moons. Click to drill in. <br><br><img src="explainers/img/galaxy.png" alt="The galaxy view: stars for users with their sessions in orbit"> |

- **Search messages** (press `/`): each hit is the call where the words first appeared, not every later call that repeats them.
- **Export** a session as one self-contained HTML page to send to someone, or any table as CSV.
- **Filter** by user, date range and firewall level. Every view is a link you can share.
- **Leave it open** while the proxy writes: a "new calls" notice appears, and one click loads them.

More to look at: a [video tour](explainers/console-explainer.mp4) (80 s, no sound) and an animated explainer of how
it works, `explainers/index.html`, to open in your browser.

## Use it on your own log
```bash
python3 -m console --db /path/to/proxy.db                 # a log from either proxy below
python3 -m console --db a.db --db b.db --port 8100        # several logs, switch in the UI
```
It reads the logs of [llm-proxy-log](https://github.com/claudiucalomfirescu/llm-proxy-log) and
[llm-proxy-firewall](https://github.com/claudiucalomfirescu/llm-proxy-firewall), and any SQLite file with a
similar `calls` table ([the format](blueprint/SPEC.md)). The firewall views appear only if the log has firewall data.

To see names instead of hashed API keys, have your agents send `X-Agent-User` to the proxy, and optionally
`X-Agent-Dept` and `X-Session-Id`.

The console has no login and listens on your machine only. Logs hold full conversations, so keep it that way.

## How it works
```mermaid
flowchart LR
  A[agents] -- X-Agent-User, X-Session-Id --> P[LLM proxy] --> LLM[(LLM)]
  P -- appends --> L[(proxy.db<br/>calls · signals · admin_actions)]
  L -- read-only --> S[console server<br/>in-memory index] -- JSON API --> UI[drill-down UI<br/>+ galaxy 3D]
```
- **Never blocks the proxy.** The log is opened with SQLite `mode=ro`, outside any transaction.
- **Fast on big logs.** The small columns of every call are indexed in memory, so charts never parse the big JSON.
- **Conversations, not requests.** Each call contributes only the messages it added, and each tool result goes
  back under the tool call that asked for it.
- **Works offline.** Plain JavaScript modules and SVG, Three.js included, no build step, no CDN.

Every number in the UI comes from a JSON API you can call yourself; tables also come as CSV with `&format=csv`. See
[ARCHITECTURE.md](blueprint/ARCHITECTURE.md).

## Rebuild it from the blueprint

The code is one rendering of the specification; [`blueprint/`](blueprint/) is the system itself.

| File | What it holds |
|---|---|
| [GOAL.md](blueprint/GOAL.md) | why it exists, who it is for, what success looks like, non-goals |
| [SPEC.md](blueprint/SPEC.md) | the source of truth: components, versioned contracts and numbered requirements (R-…) |
| [ARCHITECTURE.md](blueprint/ARCHITECTURE.md) | how the parts fit, and where each requirement lives in the code |
| [PROMPTS.md](blueprint/PROMPTS.md) | the ordered prompts that built it (P-01…), plus P-REBUILD and P-VERIFY |
| [DECISIONS.md](blueprint/DECISIONS.md) | every design choice, with the alternatives and consequences |
| [ROADMAP.md](blueprint/ROADMAP.md) | milestones done and what comes next |

To regenerate the project, give a coding model the `blueprint/` folder and the **P-REBUILD**
prompt from PROMPTS.md, then run **P-VERIFY**. The tests in `tests/` cite the requirement ids
they prove and `demo/data/` holds recorded traffic, so you can tell whether the rebuild behaves
like this one. The method behind it is [Prax Systems](https://github.com/claudiucalomfirescu/prax-systems/blob/main/README.md).

## Tests
```bash
python3 -m unittest discover -s tests -t .      # offline, a few seconds
python3 tools/prax_check.py . --level silver    # Prax Systems compliance
```

## Layout
```
blueprint/    GOAL · SPEC · ARCHITECTURE · PROMPTS · DECISIONS · ROADMAP (rebuild from these)
console/      index.py (read-only log, in-memory index) · store.py (queries) · transcript.py (conversations) · server.py
web/          app.js (router, header) · views/ (one file per screen) · charts.js (SVG) · galaxy.js · export.js · vendor/
demo/         data/*.db.xz (recorded logs) · DEMO.md · live_replay.py
tests/        fixtures.py (logs in every schema) · test_store.py · test_server.py
explainers/   index.html (animated) · tour.webp · img/ · console-explainer.mp4 · video/ (Remotion source)
tools/        make_samples.py (builds demo/data) · capture.js (retakes every picture here) · prax_check.py
```

Licence: Apache 2.0. Three.js: MIT (web/vendor/THREE-LICENSE).
