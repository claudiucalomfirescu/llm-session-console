/* Two periods, or two users, side by side (#/compare). Side A is the shared filter (from, to, user);
   side B is vs_from, vs_to, vs_user ("*" = everyone). With nothing chosen it compares the newest whole weeks of the log with
   as many weeks before them, so that a Monday sits against a Monday. */
import { css, fmt, lines, shortDate } from "../charts.js";
import { $, $$, api, esc, here, log, parseHash } from "../state.js";
import { addDays, daysBetween, dollars, LEVELS, picker, bindPickers, seconds } from "../ui.js";

/* What side A and side B cover. B defaults to the same number of days just before A. */
export function sides(q, meta) {
  const span = daysBetween(meta.first, meta.last).length, recent = Math.floor(span / 14) * 7 || Math.max(1, Math.floor(span / 2));
  const to = q.to || meta.last, from = q.from || (q.vs_user ? meta.first : addDays(to, 1 - recent));
  const days = daysBetween(from, to).length;
  const a = { from, to, user: q.user || "" };
  const b = q.vs_user ? { from: q.vs_from || from, to: q.vs_to || to, user: q.vs_user === "*" ? "" : q.vs_user }
    : { from: q.vs_from || addDays(from, -days), to: q.vs_to || addDays(from, -1), user: a.user };
  return { a, b };
}

const change = (a, b) => a === b || b && Math.abs((a - b) / b) < 0.005 ? '<span class="muted">same</span>' : !b ? '<span class="up">only in A</span>' : !a ? '<span class="down">only in B</span>'
  : `<span class="${a > b ? "up" : "down"}">${a > b ? "▲" : "▼"} ${a > b * 10 ? (a / b).toFixed(0) + "×" : Math.abs(Math.round((100 * (a - b)) / b)) + "%"}</span>`;

export async function viewCompare(view) {
  const { q } = parseHash(), { a, b } = sides(q, log.meta);
  const [d, users] = await Promise.all([
    api("compare", { from: a.from, to: a.to, user: a.user, vs_from: b.from, vs_to: b.to, vs_user: b.user || "*" }),
    api("users", { from: "", to: "" })]);
  const name = (s) => `${s.user ? s.user + ", " : ""}${shortDate(s.from)} – ${shortDate(s.to)}`;
  const A = css("--accent"), B = css("--second"), ta = d.a.totals, tb = d.b.totals;
  const rows = [["Calls", ta.calls, tb.calls], ["Sessions", ta.sessions, tb.sessions], ["Active users", ta.users, tb.users], ["Tokens", ta.tokens, tb.tokens],
    ["Tokens per call", ta.calls && ta.tokens / ta.calls, tb.calls && tb.tokens / tb.calls], ["Median latency", ta.p50_ms, tb.p50_ms, seconds], ["p95 latency", ta.p95_ms, tb.p95_ms, seconds],
    ["Cost", ta.cost, tb.cost, dollars], ["Errors", ta.errors, tb.errors],
    ...(log.meta.has_signals ? LEVELS.map((l) => ["Firewall: " + l, ta.firewall[l] || 0, tb.firewall[l] || 0]) : [])];
  const side = (key, s, color, prefix) => `<div class="side"><span class="dot big" style="background:${color}"></span><b>${key}</b>
    <input type="date" data-key="${prefix}from" value="${s.from}" aria-label="${key} from"> – <input type="date" data-key="${prefix}to" value="${s.to}" aria-label="${key} to">
    <select data-key="${prefix}user" aria-label="${key} user"><option value="">${prefix ? "same as A" : "everyone"}</option>${prefix && s.user !== a.user && !s.user ? '<option value="*" selected>everyone</option>' : ""}${users.map((u) =>
      `<option ${(prefix ? q.vs_user : s.user) === u.user ? "selected" : ""}>${esc(u.user)}</option>`).join("")}</select></div>`;
  const movers = (title, list) => !list.length ? "" : `<section class="card span-6"><h2>${title}</h2><table class="movers"><thead><tr><th></th><th class="num">A</th><th class="num">B</th><th class="num">Change</th></tr></thead><tbody>
    ${list.slice(0, 10).map((r) => `<tr><td>${esc(r.key)}</td><td class="num">${fmt(r.a)}</td><td class="num muted">${fmt(r.b)}</td><td class="num nowrap">${change(r.a, r.b)}</td></tr>`).join("")}</tbody></table></section>`;
  const metric = q.metric === "firewall" && !log.meta.has_signals ? "calls" : q.metric || "calls";
  const value = (r) => metric === "firewall" ? r.warning + r.block : r[metric];

  view.innerHTML = `
    <div class="head"><h1>Compare <small>${esc(name(a))} against ${esc(name(b))}</small></h1></div>
    <section class="card sides">${side("A", a, A, "")}${side("B", b, B, "vs_")}<button class="btn ghost" id="swap">Swap</button><button class="btn ghost" id="reset">Reset</button></section>
    <div class="grid">
      <section class="card span-4"><table class="movers"><thead><tr><th>Total</th><th class="num">A</th><th class="num">B</th><th class="num">Change</th></tr></thead><tbody>
        ${rows.map(([label, x, y, show = fmt]) => `<tr><td>${label}</td><td class="num"><b>${show(x)}</b></td><td class="num muted">${show(y)}</td><td class="num nowrap">${change(x || 0, y || 0)}</td></tr>`).join("")}</tbody></table></section>
      <section class="card span-8"><div class="row"><h2>Day by day</h2>${picker("metric", ["calls", "sessions", "tokens", ...(log.meta.has_signals ? ["firewall"] : [])], (m) => m === "firewall" ? "warnings + blocks" : m)}</div><div id="lines"></div>
        <div class="legend"><span><i style="background:${A}"></i>A: ${esc(name(a))}</span><span><i style="background:${B}"></i>B: ${esc(name(b))}</span></div></section>
      ${a.user === b.user && !a.user ? movers("Who moved most (calls)", d.users) : ""}${movers("Tools the LLM called", d.tools)}${movers("Firewall topics", d.topics)}${d.models.length > 1 ? movers("Models that answered", d.models) : ""}
    </div>`;
  const points = (s, rows_) => { const by = Object.fromEntries(rows_.map((r) => [r.bucket, r])); return daysBetween(s.from, s.to).map((day) => ({ bucket: day, value: by[day] ? value(by[day]) : 0 })); };
  lines($("#lines"), [{ label: "A", color: A, rows: points(a, d.a.series) }, { label: "B", color: B, dashed: true, rows: points(b, d.b.series) }], { height: 360 });
  bindPickers(view);
  $$("[data-key]:not(.seg)", view).forEach((input) => input.addEventListener("change", () => here({ range: "custom", from: a.from, to: a.to, [input.dataset.key]: input.value })));
  $("#swap").addEventListener("click", () => here({ range: "custom", ...b, vs_from: a.from, vs_to: a.to, vs_user: a.user === b.user ? "" : a.user || "*" }));
  $("#reset").addEventListener("click", () => here({ range: "", from: "", to: "", user: "", vs_from: "", vs_to: "", vs_user: "" }));
}
