/* Small HTML builders used by several views: dates, firewall badges, KPI tiles, tables, highlights. */
import { css, fmt, shortDate } from "./charts.js";
import { $$, esc, here, log, parseHash, sessionLink } from "./state.js";

// ---- dates (all UTC, as logged) --------------------------------------------------------------------
export const dayLabel = (d) => d ? new Date(d + "T00:00:00Z").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
export const time = (ts) => ts ? ts.slice(11, 16) : "";
export const dateTime = (ts) => ts ? `${shortDate(ts.slice(0, 10))} ${time(ts)}` : "";
export const addDays = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (from, to) => { const out = []; for (let d = from; d && d <= to; d = addDays(d, 1)) out.push(d); return out; };
export const seconds = (ms, digits = 1) => ms == null ? "–" : (ms / 1000).toFixed(digits) + "s";
export const dollars = (v) => v ? "$" + v.toFixed(v < 1 ? 4 : 2) : "$0";
export function duration(from, to) {
  const s = (new Date(to) - new Date(from)) / 1000;
  return s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`;
}

export const smooth = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

// ---- firewall levels ---------------------------------------------------------------------------------
export const LEVELS = ["info", "warning", "block"];
export const rank = (level) => LEVELS.indexOf(level) + 1;
export const worst = (levels) => levels.reduce((a, b) => rank(b) > rank(a) ? b : a, null);
export const levelColor = (level) => css(level ? "--" + level : "--none");
export const deptColor = (dept) => log.colors[dept] || "#888";
export const badge = (level) => level ? `<span class="badge ${esc(level)}">${esc(level)}</span>` : "";
export const fwBadges = (counts) => LEVELS.filter((l) => counts && counts[l]).reverse()
  .map((l) => `<span class="badge ${l}" title="${counts[l]} ${l} finding(s)">${l[0].toUpperCase()} ${counts[l]}</span>`).join(" ");
export const levelLegend = () => log.meta.has_signals ? LEVELS.map((l) => `<span><i style="background:${levelColor(l)}"></i>${l}</span>`).join("") : "";

// ---- tiles and pickers -------------------------------------------------------------------------------
export const tile = (value, label, { cls = "", title = "" } = {}) =>
  `<div class="kpi ${cls}" title="${esc(title)}"><div class="v">${typeof value === "number" ? fmt(value) : esc(value)}</div><div class="l">${esc(label)}</div></div>`;
export const fwTile = (counts) => !log.meta.has_signals ? "" : `<div class="kpi fw"><div class="v">${LEVELS.map((l) =>
  `<span class="lv-${l}" title="${l}">${fmt(counts[l] || 0)}</span>`).join("<i>·</i>")}</div><div class="l">info · warning · block</div></div>`;

/* A segmented control bound to one hash key; the first option is the default and leaves the key out. */
export const picker = (key, options, label = (o) => o) => `<div class="seg" data-key="${key}">${options.map((o, i) =>
  `<button data-value="${i ? esc(o) : ""}" class="${(parseHash().q[key] || options[0]) === o ? "on" : ""}">${esc(label(o))}</button>`).join("")}</div>`;
export function bindPickers(root) {
  $$(".seg[data-key]", root).forEach((seg) => seg.addEventListener("click", (e) => {
    if (e.target.dataset.value != null) here({ [seg.dataset.key]: e.target.dataset.value });
  }));
}
export const levelPicker = () => picker("level", ["all", ...LEVELS], (l) => l === "all" ? "all" : l === "block" ? "block" : "≥ " + l);

// ---- tables ------------------------------------------------------------------------------------------
/* Rows are links: click or Enter opens data-href. */
export function bindRows(root) {
  $$("tr[data-href]", root).forEach((tr) => {
    tr.tabIndex = 0;
    tr.addEventListener("click", () => (location.hash = tr.dataset.href));
    tr.addEventListener("keydown", (e) => e.key === "Enter" && (location.hash = tr.dataset.href));
  });
}
export function sessionsTable(container, sessions, { showUser = false } = {}) {
  if (!sessions.length) { container.innerHTML = '<div class="empty">No sessions match.</div>'; return; }
  container.innerHTML = `<table><thead><tr><th>Started</th>${showUser ? "<th>User</th>" : ""}<th>Title / first message</th>
    <th class="num">Calls</th><th class="num">Tokens</th><th class="num">Length</th><th>Firewall</th><th>Session</th></tr></thead><tbody>
    ${sessions.map((s) => `<tr data-href="${esc(sessionLink(s.session))}">
      <td class="muted nowrap">${dateTime(s.started)}</td>${showUser ? `<td class="nowrap"><span class="dot" style="background:${deptColor(s.dept)}"></span>${esc(s.user)}</td>` : ""}
      <td>${esc((s.title || "").slice(0, 100))}</td><td class="num">${s.calls}</td><td class="num">${fmt(s.tokens)}</td>
      <td class="num">${duration(s.started, s.ended)}</td><td class="nowrap">${fwBadges(s.firewall) || badge(s.max_level)}</td>
      <td class="mono muted">${esc(s.session.slice(0, 14))}</td></tr>`).join("")}</tbody></table>`;
  bindRows(container);
}

// ---- highlights ----------------------------------------------------------------------------------------
/* Escape `text`, wrapping every occurrence of the given terms: terms = {lowercase text: css class}. */
export function mark(text, terms) {
  const keys = Object.keys(terms).filter(Boolean).sort((a, b) => b.length - a.length);
  if (!keys.length) return esc(text);
  const pattern = new RegExp("(" + keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi");
  return String(text == null ? "" : text).split(pattern).map((part, i) => i % 2 ? `<mark class="hit ${terms[part.toLowerCase()] || ""}">${esc(part)}</mark>` : esc(part)).join("");
}
