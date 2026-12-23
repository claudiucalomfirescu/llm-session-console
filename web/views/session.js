/* One session as a conversation (#/s/<session>?call=<id>&replay=1): a strip of its LLM calls, then each
   call with only the messages it added, tool calls as cards, and firewall findings where they apply. */
import { fmt, waterfall } from "../charts.js";
import { $, $$, api, esc, log, parseHash, sessionLink, userLink } from "../state.js";
import { badge, dateTime, duration, fwTile, levelColor, dayLabel, levelLegend, mark, seconds, smooth, tile, time, worst } from "../ui.js";
import { startReplay } from "./replay.js";

const stepLevel = (s) => worst([s.firewall_level, ...s.signals.map((x) => x.level)]);

export async function viewSession(view, id) {
  const { q } = parseHash(), d = await api("session/" + encodeURIComponent(id)), day = d.started.slice(0, 10);
  $("#crumb-up").innerHTML = `<a href="${userLink(d.user)}">${esc(d.user)}</a><span class="sep">›</span>
    <a href="${userLink(d.user, { from: day, to: day, range: "custom" })}">${dayLabel(day)}</a><span class="sep">›</span>`;
  const all = (key) => d.steps.flatMap((s) => s[key]);
  const findings = {};
  all("signals").concat(d.loose_signals).forEach((s) => (findings[s.level] = (findings[s.level] || 0) + 1));
  const toolNames = d.steps.map((s) => toolCalls(s).map((tc) => (tc.function || {}).name));
  const labels = Object.entries(d.labels).filter(([k]) => k !== "title")
    .map(([k, v]) => `<span class="badge out">${esc(k)}: ${esc(typeof v === "object" ? JSON.stringify(v) : v)}</span>`).join(" ");

  view.innerHTML = `
    <div class="head"><h1>${esc(d.labels.title || "Session " + id.slice(0, 14))} <small>${esc(d.user)} · ${esc(d.dept)} · ${dateTime(d.started)} → ${time(d.ended)}</small></h1>
      <div class="actions"><a class="btn ghost" id="prev" hidden>‹ prev</a><a class="btn ghost" id="next" hidden>next ›</a>
        <button class="btn" id="replay" title="Play the session back message by message">▶ Replay</button></div></div>
    <div class="kpis">${tile(d.totals.calls, "LLM calls")}${tile(toolNames.flat().length, "tool calls")}${tile(d.totals.tokens, "tokens")}
      ${tile(duration(d.started, d.ended), "wall time")}${tile(seconds(d.steps.reduce((n, s) => n + (s.duration_ms || 0), 0)), "waiting on the LLM")}${fwTile(findings)}</div>
    <section class="card strip"><div class="row"><h2>Timeline</h2><span class="legend"><span><i style="background:${levelColor(null)}"></i>LLM call (width = latency)</span>
      <span><i class="rail-i"></i>agent running tools</span><span><i class="tick-i"></i>tool call</span>${levelLegend()}</span></div><div id="strip"></div></section>
    <section class="card about">${labels ? `<div>${labels}</div>` : ""}
      <details><summary>System prompt (${fmt((d.system_prompt || "").length)} chars)</summary><div class="msg system">${esc(d.system_prompt || "(none)")}</div></details>
      <details><summary>Tools offered to the LLM (${d.tools.length})</summary>${d.tools.map((t) => `<span class="chip-t">${esc(t)}</span>`).join("")}</details>
      ${d.loose_signals.length + d.loose_actions.length ? `<details open><summary>Session-level firewall events</summary>${d.loose_signals.map(findingHtml).join("")}${d.loose_actions.map(actionHtml).join("")}</details>` : ""}</section>
    <div class="steps">${d.steps.map((s, i) => stepHtml(s, i, highlighter(d.steps))).join("")}</div>`;

  const strip = waterfall($("#strip"), d.steps.map((s, i) => ({ ...s, level: stepLevel(s), tools: toolNames[i] })), { levelColor,
    tipHtml: (s, i) => `<b>Call #${i + 1} · ${s.ts.slice(11, 19)}</b>${seconds(s.duration_ms)} · ${fmt(s.prompt_tokens)} in · ${fmt(s.completion_tokens)} out ${badge(s.level)}
      ${s.tools.length ? `<div>🔧 ${s.tools.map(esc).join(", ")}</div>` : ""}<div class="muted">click to jump</div>`,
    onClick: (s) => jumpTo(s.call_id, "start") });
  $$("[data-raw]", view).forEach((b) => b.addEventListener("click", () => showRaw(b.dataset.raw)));
  $("#replay").addEventListener("click", () => startReplay(view, strip));
  if (q.replay === "1") startReplay(view, strip);
  else if (q.call) jumpTo(q.call, "center");
  linkNeighbours(d.user, id);
}

function jumpTo(call, block) {
  const step = document.getElementById("call-" + call);
  if (!step) return;
  step.classList.remove("flash"); void step.offsetWidth; step.classList.add("flash");   // restart the animation
  step.scrollIntoView({ block, behavior: smooth() });
}

/* ‹ prev and next › walk the same user's sessions, within the current filters. */
async function linkNeighbours(user, id) {
  const list = await api("sessions", { user }).catch(() => []), at = list.findIndex((s) => s.session === id);
  if (at < 0) return;
  [["#prev", list[at + 1]], ["#next", list[at - 1]]].forEach(([button, s]) => {
    if (!s || !$(button)) return;
    Object.assign($(button), { href: sessionLink(s.session), hidden: false, title: `${dateTime(s.started)} · ${s.title || s.session}` });
  });
}

// ---- one call ----------------------------------------------------------------------------------------
const toolCalls = (s) => (s.output && s.output.tool_calls) || [];

/* Returns highlight(callId, direction)(text): marks the words the firewall matched, on the side it
   found them (request = what the agent sent, response = the LLM's answer). `matched` may join hits with " + ". */
function highlighter(steps) {
  const signals = Object.fromEntries(steps.map((s) => [s.call_id, s.signals]));
  return (callId, direction) => {
    const terms = {};
    (signals[callId] || []).filter((s) => s.matched && (s.direction || "request") === direction).forEach((s) =>
      String(s.matched).toLowerCase().split(" + ").map((t) => t.trim()).filter((t) => t.length >= 3).forEach((t) => (terms[t] = worst([terms[t], s.level]))));
    return (text) => mark(text, terms);
  };
}

/* data-beat marks what replay reveals one at a time: "in" = sent to the LLM, "out" = its answer. */
function stepHtml(s, i, highlight) {
  const level = stepLevel(s), out = s.output || {}, sent = highlight(s.call_id, "request"), answered = highlight(s.call_id, "response");
  const blocked = s.firewall_level === "block" || s.actions.some((a) => a.action === "replace_response");
  const returned = s.input.filter((m) => m.paired).length;
  return `<article class="step ${level ? "lv-" + level : ""}" id="call-${s.call_id}" data-step="${i}">
    <div class="step-head"><b>#${i + 1}</b><span class="mono">${(s.ts || "").slice(11, 19)}</span><span class="mono">${esc(s.upstream_model || s.model || s.path)}</span>
      <span>${fmt(s.prompt_tokens)} in · ${fmt(s.completion_tokens)} out</span><span>${seconds(s.duration_ms)}</span><span>${esc(s.finish_reason)}</span>${badge(level)}
      ${s.status >= 400 ? `<span class="badge block">HTTP ${s.status}</span>` : ""}<button class="icon" data-raw="${s.call_id}" title="Raw request and response">{ } raw</button></div>
    <div class="msgs">
      ${returned ? `<div class="returned" data-beat="in">↩ the agent ran the tool${returned > 1 ? "s" : ""} and sent back ${returned} result${returned > 1 ? "s" : ""} (shown under each call above)</div>` : ""}
      ${s.input.filter((m) => !m.paired).map((m) => messageHtml(m, sent, highlight)).join("")}
      ${s.error ? `<div class="msg blocked" data-beat="out"><span class="who">error</span>${esc(typeof s.error === "string" ? s.error : JSON.stringify(s.error))}</div>` : ""}
      ${out.reasoning ? `<details class="reasoning" data-beat="out"><summary>LLM's reasoning (${fmt(out.reasoning.length)} chars)</summary><div>${esc(out.reasoning)}</div></details>` : ""}
      ${out.content ? `<div class="msg assistant ${blocked ? "blocked" : ""}" data-beat="out"><span class="who">${blocked ? "⛔ proxy, answering as the LLM: blocked" : "LLM"}</span>${answered(out.content)}</div>` : ""}
      ${toolCalls(s).map((tc) => toolHtml(tc, answered, highlight)).join("")}
    </div>
    ${s.signals.length + s.actions.length ? `<div class="verdicts" data-beat="out">${s.signals.map(findingHtml).join("")}${s.actions.map(actionHtml).join("")}</div>` : ""}
  </article>`;
}

function messageHtml(m, sent, highlight) {
  const who = m.role === "tool" ? `tool result${m.name ? " · " + m.name : ""}` : m.role === "user" ? "user / agent" : m.role;
  const data = m.role === "tool" ? parse(m.content) : undefined;
  return `<div class="msg ${esc(m.role)}" data-beat="in"><span class="who">${esc(who)}</span>${sent(data === undefined ? m.content : JSON.stringify(data, null, 1))}${(m.tool_calls || []).map((tc) => toolHtml(tc, sent, highlight)).join("")}</div>`;
}

// ---- one tool call -------------------------------------------------------------------------------------
const parse = (text) => { try { return JSON.parse(text); } catch (e) { return undefined; } };
const short = (v, n = 48) => { const t = typeof v === "string" ? v : JSON.stringify(v) || ""; return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const pretty = (raw) => { const data = parse(raw); return data === undefined ? String(raw) : JSON.stringify(data, null, 2); };
const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);
const fields = (o, n, markup) => Object.entries(o).slice(0, n).map(([k, v]) => `<span class="kv"><i>${esc(k)}</i> ${markup(short(v))}</span>`).join("");

/* A card: name and arguments, then the result the agent sent back in the next call, summarised. */
function toolHtml(tc, answered, highlight) {
  const f = tc.function || {}, args = parse(f.arguments), result = parse(tc.result);
  const returned = tc.result == null ? null : highlight(tc.result_in, "request");
  const cut = isObject(args) ? Object.values(args).some((v) => short(v).endsWith("…")) : (f.arguments || "").length > 160;
  const summary = returned == null ? '<span class="muted">no result in the log (the session ended or was blocked first)</span>'
    : Array.isArray(result) ? `${result.length} row${result.length === 1 ? "" : "s"}${isObject(result[0]) ? " · " + esc(Object.keys(result[0]).slice(0, 5).join(", ")) : ""}`
    : isObject(result) && result.error ? `<b class="err">error</b> ${returned(short(result.error, 140))}`
    : isObject(result) ? fields(result, 4, returned) : returned(short(tc.result, 160));
  const full = returned == null ? "" : returned(pretty(tc.result));
  const hidden = full.includes('<mark class="hit') && !summary.includes("<mark");   // the matched words are further down
  return `<div class="tool" data-beat="out"><div class="tool-call"><span class="tname">🔧 ${esc(f.name || "?")}</span>${isObject(args) ? fields(args, 20, answered) : `<span class="kv">${answered(short(f.arguments || "", 160))}</span>`}</div>
    <div class="tool-res"><span class="arrow">↳</span>${summary}</div>
    ${cut ? `<details><summary>full arguments</summary><pre class="json">${answered(pretty(f.arguments))}</pre></details>` : ""}
    ${full ? `<details ${hidden ? "open" : ""}><summary>full result${hidden ? ", with the words the firewall matched" : ""}</summary><pre class="json">${full}</pre></details>` : ""}</div>`;
}

// ---- firewall events -------------------------------------------------------------------------------------
function findingHtml(s) {
  const where = { response: "in the LLM's answer", request: "in what the agent sent" }[s.direction] || "";
  return `<div class="sig">${badge(s.level)}<div><b>${esc(s.topic)}</b> <span class="muted">${["", s.detector, s.rule, where].filter((x, i) => !i || x).map(esc).join(" · ")}</span>
    ${s.confidence != null ? `<span class="conf" title="confidence ${s.confidence}"><i style="width:${Math.round(100 * s.confidence)}%"></i></span>` : ""}
    ${s.matched ? `<div>matched <mark class="hit ${esc(s.level)}">${esc(s.matched)}</mark></div>` : ""}${s.rationale ? `<div class="muted">${esc(s.rationale)}</div>` : ""}</div></div>`;
}
const actionHtml = (a) => `<div class="sig"><span class="badge out">${esc(a.action.replaceAll("_", " "))}</span><div><b>${esc(a.actor)}</b>
  <span class="muted">${dateTime(a.ts)}${a.topic ? " · " + esc(a.topic) : ""}</span><div class="muted">${esc(a.reason)}</div></div></div>`;

async function showRaw(id) {
  const c = await api("call/" + id), section = (title, data) => `<h2>${title}</h2><pre class="json">${esc(JSON.stringify(data, null, 2))}</pre>`;
  $("#modal-title").textContent = `Call ${id} · ${c.ts} · ${c.user}`;
  $("#modal-body").innerHTML = section("Request", c.request) + section("Response", c.response)
    + section("Usage, labels and route", { usage: c.usage, labels: c.labels, route: c.route, attempts: c.attempts, firewall_level: c.firewall_level });
  $("#modal").showModal();
}
