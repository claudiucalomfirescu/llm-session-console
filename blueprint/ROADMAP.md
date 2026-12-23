# Roadmap · llm-session-console

Status: ✅ done · 🔜 in progress · ⏳ planned · 💤 parked

| Milestone | Delivers | Status |
|---|---|---|
| M1 · Read any proxy log, read-only | R-001…R-004, R-015…R-017 | ✅ 2026-10-30 |
| M2 · Drill-down: global → user → day → session → call | R-005…R-011, R-021, R-024 | ✅ 2026-10-30 |
| M3 · Firewall layer (K-log-schema@2) | R-012, R-023 | ✅ 2026-10-30 |
| M4 · Galaxy 3D | R-013, R-022 | ✅ 2026-10-30 |
| M5 · Clone-and-see: bundled demo logs, live replay, explainer | R-018, R-101, R-102 | ✅ 2026-10-30 |
| M6 · Contract tests against the owners' demo DBs | R-002 on llm-proxy-log and llm-proxy-firewall fixtures | ✅ 2026-10-30 (both fixtures on `split` load; also bundled as demo logs) |
| M7 · Read a session at a glance: tool cards, timeline strip, replay, matched-text highlights, day timeline | R-025…R-029 | ✅ 2026-11-13 |
| M8 · Compare and export; message search; all-sessions list; reasoning; new-calls notice | R-030…R-032, R-014, R-016 | ✅ 2026-12-23 |

## Next
- Compare across two logs (before and after a prompt or model change), not only within one.
- Follow one tool across sessions: who calls it, with what arguments, how often it returns an error.
- Tool executions as their own layer if a proxy starts logging them (today the console only sees
  that the LLM *asked* for a tool, and the result the agent sent back next turn).

## Ideas, not commitments
- Galaxy time-lapse: replay a day and watch planets appear as sessions start (the day timeline is the 2D version).
- Replay a whole day: step through every session on the day timeline in time order.
- Cost estimates from a price table for models that do not report cost.
- Optional read-only link to the firewall's admin API (block / unblock from the console) — kept
  out for now so the console stays strictly read-only.
- Per-user anomaly hints (a user suddenly 5× their usual volume, an unusual hour).
