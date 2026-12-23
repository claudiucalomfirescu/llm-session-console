"""Turn a session's raw calls into a readable conversation.

Each chat-completions request carries the WHOLE conversation so far, so reading the calls one after the
other repeats everything. Here each call contributes only what is new: the messages added since the
previous call (the user's next message, tool results), then the LLM's answer. Firewall findings and
admin actions are attached to the call they belong to.
"""
import json


def parse_json(value):
    """The parsed value of a JSON column, or the value itself when it is not JSON."""
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value.strip())
    except ValueError:
        return value


def text_of(content):
    """OpenAI content is a string or a list of parts; the console shows text and names the other parts."""
    if isinstance(content, list):
        return "\n".join((p.get("text") or f"[{p.get('type', 'part')}]") if isinstance(p, dict) else str(p) for p in content)
    return content


def tool_calls_of(message):
    return [tc for tc in (message or {}).get("tool_calls") or [] if isinstance(tc, dict)]


def tool_name(tool_call):
    return (tool_call.get("function") or {}).get("name") or "?"


# --- responses ------------------------------------------------------------------------------------
def parse_response(raw):
    """{message, finish_reason, usage, model, error} from a stored response (plain JSON or an SSE stream)."""
    if raw is None:
        return {}
    data = parse_json(raw)
    if isinstance(data, str) and any(line.startswith("data:") for line in data.splitlines()):
        return _parse_stream(data)
    if not isinstance(data, dict):
        return {"raw": data}
    if data.get("error") and not data.get("choices"):
        return {"error": data["error"]}
    choice = (data.get("choices") or [{}])[0]
    return {"message": choice.get("message"), "finish_reason": choice.get("finish_reason"),
            "usage": data.get("usage"), "model": data.get("model")}


def _parse_stream(text):
    """Reassemble server-sent events into one message. Comment lines (": OPENROUTER PROCESSING") are skipped."""
    out, content, reasoning, calls = {}, [], [], {}
    for line in text.splitlines():
        chunk = parse_json(line[5:]) if line.startswith("data:") else None
        if not isinstance(chunk, dict):
            continue
        out.update({k: chunk[k] for k in ("model", "usage", "error") if chunk.get(k)})
        for choice in chunk.get("choices") or []:
            delta = choice.get("delta") or {}
            content.append(delta.get("content") or "")
            reasoning.append(delta.get("reasoning") or delta.get("reasoning_content") or "")
            for part in delta.get("tool_calls") or []:
                call = calls.setdefault(part.get("index", 0), {"id": None, "function": {"name": "", "arguments": ""}})
                call["id"] = call["id"] or part.get("id")
                for key in ("name", "arguments"):
                    call["function"][key] += (part.get("function") or {}).get(key) or ""
            out["finish_reason"] = choice.get("finish_reason") or out.get("finish_reason")
    out["message"] = {"role": "assistant", "content": "".join(content) or None}
    if any(reasoning):
        out["message"]["reasoning"] = "".join(reasoning)
    if calls:
        out["message"]["tool_calls"] = [calls[i] for i in sorted(calls)]
    return out


# --- what each call adds --------------------------------------------------------------------------
def _same(a, b):
    """Same message? Clients re-send an answer slightly changed (null content as "", trailing spaces cut)."""
    clean = lambda m: str(text_of(m.get("content")) or "").strip()  # noqa: E731
    ids = lambda m: [tc.get("id") for tc in tool_calls_of(m)]       # noqa: E731
    return a.get("role") == b.get("role") and clean(a) == clean(b) and ids(a) == ids(b)


def new_messages(prev, cur):
    """The messages `cur` adds to the conversation `prev` (the previous request plus its answer)."""
    n = 0
    while n < len(prev) and n < len(cur) and _same(prev[n], cur[n]):
        n += 1
    if n < len(prev) and n < len(cur):   # the client rewrote its history, e.g. trimmed old messages
        for i in range(len(cur) - 1, n - 1, -1):
            if _same(cur[i], prev[-1]):  # pick up after the last answer we have already shown
                return cur[i + 1:]
    return [m for m in cur[n:] if m.get("role") != "system"]


def walk(calls):
    """Yield (call, request, added messages, parsed response) for the calls of one session, in order."""
    seen = []
    for call in calls:
        request = parse_json(call.get("request"))
        request = request if isinstance(request, dict) else {}
        messages = [m for m in request.get("messages") or [] if isinstance(m, dict)]
        response = parse_response(call.get("response"))
        yield call, request, new_messages(seen, messages), response
        seen = messages + ([response["message"]] if response.get("message") else [])


# --- one session ----------------------------------------------------------------------------------
def pair_tool_results(steps):
    """Put each tool result next to the tool call that asked for it.

    The LLM asks for tools in call N's answer; the agent runs them and sends the results in call N+1's
    request. Read in that order, the result sits far from its question. Here every tool call in an
    answer gets `result` (the content the agent sent back) and `result_in` (the call that carried it),
    and that tool message is marked `paired` so the UI shows it once, under its call."""
    asked = {}
    for step in steps:
        for m in step["input"]:
            call = asked.get(m["tool_call_id"]) if m["role"] == "tool" else None
            if call:
                call["result"], call["result_in"] = m["content"], step["call_id"]
                m["paired"], m["name"] = True, m["name"] or tool_name(call)
        asked.update({tc["id"]: tc for tc in tool_calls_of(step["output"]) if tc.get("id")})


def _group_by_call(rows):
    out = {}
    for r in rows:
        out.setdefault(r.get("call_id"), []).append(r)
    return out


STEP_COLUMNS = ("ts", "path", "status", "model", "upstream_model", "route", "duration_ms", "prompt_tokens", "completion_tokens",
                "total_tokens", "cost", "firewall_level")


def build_session(session, calls, signals, actions):
    signals, actions = _group_by_call(signals), _group_by_call(actions)
    steps, tools, system_prompt = [], set(), None
    for call, request, added, response in walk(calls):
        tools.update(tool_name(t) for t in request.get("tools") or [] if isinstance(t, dict))
        first = (request.get("messages") or [{}])[0]
        if system_prompt is None and first.get("role") == "system":
            system_prompt = text_of(first.get("content"))
        answer = response.get("message")
        steps.append({
            "call_id": call["id"], **{k: call.get(k) for k in STEP_COLUMNS},
            "finish_reason": call.get("finish_reason") or response.get("finish_reason"),
            "input": [{"role": m.get("role"), "content": text_of(m.get("content")), "name": m.get("name"),
                       "tool_call_id": m.get("tool_call_id"), "tool_calls": m.get("tool_calls")} for m in added],
            "output": {**answer, "content": text_of(answer.get("content"))} if answer else None,
            "error": parse_json(call.get("error")) or response.get("error"),
            "signals": signals.pop(call["id"], []), "actions": actions.pop(call["id"], []),
        })
    pair_tool_results(steps)
    first, labels = calls[0], parse_json(calls[0].get("labels"))
    return {
        "session": session, "user": first.get("user"), "dept": first.get("dept"), "agent": first.get("agent"),
        "labels": labels if isinstance(labels, dict) else {}, "started": first.get("ts"), "ended": calls[-1].get("ts"),
        "system_prompt": system_prompt, "tools": sorted(tools - {"?"}), "steps": steps,
        # findings and actions not tied to one call (session-level escalation, an admin's note)
        "loose_signals": [s for group in signals.values() for s in group],
        "loose_actions": [a for group in actions.values() for a in group],
        "totals": {"calls": len(calls), "tokens": sum(c.get("total_tokens") or 0 for c in calls),
                   "cost": sum(c.get("cost") or 0 for c in calls)},
    }
