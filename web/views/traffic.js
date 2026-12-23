/* All traffic (#/) and one user (#/u/<user>): the same page, with users and departments on the first
   and tools and sessions on the second. A one-day range adds the day timeline and an hourly chart. */
import { bars, css, fmt, hbars, heatmap, shortDate, spark, timeline } from "../charts.js";
import { $, $$, api, esc, here, link, log, parseHash, userLink, sessionLink } from "../state.js";
import { addDays, badge, bindPickers, bindRows, dateTime, dayLabel, daysBetween, deptColor, dollars, fwBadges, fwTile, levelColor, levelLegend,
  levelPicker, LEVELS, picker, rank, seconds, sessionsTable, tile, time } from "../ui.js";

export async function viewTraffic(view, user) {
  const { q } = parseHash();
  const d = user ? await api("user/" + encodeURIComponent(user)) : await api("overview");
  const t = d.totals, oneDay = t.first && t.first === t.last;
  const range = !t.first ? "no calls in this range" : oneDay ? dayLabel(t.first) : `${dayLabel(t.first)} – ${dayLabel(t.last)}`;
  const heading = user
    ? `<span class="dot big" style="background:${deptColor(d.user.dept)}"></span>${esc(user)} <small>${esc(d.user.dept)} · agent ${esc(d.user.agents)} · ${range} · UTC</small>`
    : `${oneDay ? dayLabel(t.first) : "All traffic"} <small>${oneDay ? "one day" : range} · UTC</small>`;

  view.innerHTML = `
    <div class="head"><h1>${heading}</h1>${user ? `<a class="btn ghost" href="${link("/compare", { user, vs_user: "" })}">Compare</a>` : ""}</div>
    <div class="kpis">${tile(t.calls, "calls")}${tile(t.sessions, "sessions")}${user ? "" : tile(t.users, "users")}${tile(t.tokens, "tokens", { title: `${fmt(t.prompt_tokens)} in, ${fmt(t.completion_tokens)} out` })}
      ${oneDay ? "" : tile(t.days, "active days")}${tile(seconds(t.p50_ms), "p50 latency", { title: "half of the calls were faster" })}${tile(seconds(t.p95_ms), "p95 latency", { title: "95% of the calls were faster" })}
      ${tile(dollars(t.cost), "cost")}${tile(t.errors, "errors")}${fwTile(t.firewall)}</div>
    <div class="grid">
      ${oneDay ? `<section class="card span-12"><div class="row"><h2>Day timeline</h2><span class="legend"><span>one row per user, one bar per session</span>
        <span><i style="background:${levelColor(null)}"></i>clean</span>${levelLegend()}</span></div><div id="timeline"></div></section>` : ""}
      <section class="card ${user ? "span-8" : "span-12"}"><div class="row"><h2>${oneDay ? "By hour" : "Over time"}</h2>
        ${picker("metric", ["calls", "sessions", "tokens", ...(user ? [] : ["users"]), ...(log.meta.has_signals ? ["firewall"] : [])])}</div>
        <div id="series"></div>${oneDay ? "" : `<div class="muted hint">Click a bar to drill into that ${q.bucket || "day"}.</div>`}</section>
      ${user ? `
        <section class="card span-4"><h2>Tools the LLM called</h2><div id="tools"></div></section>
        <section class="card span-12"><div class="row"><h2>Sessions</h2>${log.meta.has_signals ? levelPicker() : ""}</div><div class="tbl-wrap" id="sessions"></div></section>` : `
        <section class="card span-9"><div class="row"><h2>Users</h2><span class="muted">${d.users.length} · click to drill in</span></div><div class="tbl-wrap" id="users"></div></section>
        <section class="card span-3"><h2>Departments</h2><div id="depts"></div><h2 class="next">Models that answered</h2><div id="models"></div></section>`}
      <section class="card span-12"><h2>When (weekday × hour, UTC)</h2><div id="heat"></div></section>
    </div>`;

  bindPickers(view);
  heatmap($("#heat"), d.heatmap);
  if (user) {
    hbars($("#tools"), d.tools.slice(0, 18).map((x) => ({ key: x.tool, value: x.calls })));
    sessionsTable($("#sessions"), d.sessions.filter((s) => rank(s.max_level) >= rank(q.level)));
  } else {
    usersTable($("#users"), d.users, daysBetween(t.first, t.last));
    hbars($("#depts"), d.depts.map((x) => ({ key: x.dept, value: x.calls, color: deptColor(x.dept), href: link("/", { dept: x.dept }), extra: ` · ${x.users}u` })));
    hbars($("#models"), d.models.map((x) => ({ key: x.model, value: x.calls, extra: x.errors ? ` · ${x.errors} err` : "" })));
  }
  if (!oneDay) return seriesChart($("#series"), d.series, q.metric, drillInto, user && d.tools.length > 9 ? 380 : undefined);
  const [hours, sessions] = await Promise.all([api("overview", { user, bucket: "hour" }), user ? d.sessions : api("sessions")]);
  seriesChart($("#series"), hours.series, q.metric);
  dayTimeline($("#timeline"), sessions);
}

function drillInto(row) {
  const week = parseHash().q.bucket === "week";
  here({ from: row.bucket, to: week ? addDays(row.bucket, 6) : row.bucket, range: "custom", bucket: "" });
}

/* Calls, sessions, tokens, users or firewall findings per bucket. */
export function seriesChart(container, series, metric = "calls", onClick, height) {
  const accent = css("--accent"), week = parseHash().q.bucket === "week";
  const keys = {
    calls: [{ key: "clean", label: "calls", color: accent }, { key: "blocked", label: "blocked calls", color: css("--block") }],
    sessions: [{ key: "sessions", label: "sessions", color: accent }],
    tokens: [{ key: "prompt_tokens", label: "prompt tokens", color: accent }, { key: "completion_tokens", label: "completion tokens", color: css("--second") }],
    users: [{ key: "users", label: "active users", color: accent }],
    firewall: LEVELS.map((l) => ({ key: l, label: l, color: css("--" + l) })),
  }[metric];
  bars(container, series.map((r) => ({ ...r, clean: r.calls - r.blocked })), { keys, onClick, height,
    label: (r) => r.bucket.length > 10 ? shortDate(r.bucket) + " UTC" : (week ? "Week of " : "") + dayLabel(r.bucket),
    tipExtra: (r) => (metric === "calls" ? `<div>sessions: ${fmt(r.sessions)}</div>` : "") + (metric !== "firewall" && r.warning + r.block ? `<div>${fwBadges({ warning: r.warning, block: r.block })}</div>` : "") });
}

/* A day as swimlanes: one row per user, one bar per session, coloured by its worst firewall level. */
function dayTimeline(container, sessions) {
  const lanes = {};
  sessions.forEach((s) => (lanes[s.user] = lanes[s.user] || { label: s.user, dept: s.dept, color: deptColor(s.dept), items: [] })
    .items.push({ ...s, start: s.started, end: s.ended, level: s.max_level }));
  timeline(container, Object.values(lanes).sort((a, b) => String(a.dept).localeCompare(String(b.dept)) || a.label.localeCompare(b.label)), {
    levelColor, onClick: (s) => (location.hash = sessionLink(s.session)),
    tipHtml: (s) => `<b>${esc(s.title || s.session)}</b>${esc(s.user)} · ${time(s.started)}–${time(s.ended)} · ${s.calls} call${s.calls === 1 ? "" : "s"} ${badge(s.max_level)}<div class="muted">click to open the session</div>` });
}

function usersTable(container, users, days) {
  const severity = (u) => (u.firewall.block || 0) * 1e6 + (u.firewall.warning || 0) * 1e3 + (u.firewall.info || 0);
  const columns = [["user", "User"], ["dept", "Dept"], ["calls", "Calls", "num"], ["sessions", "Sessions", "num"], ["tokens", "Tokens", "num"],
    ["active_days", "Days", "num"], ["last_seen", "Last seen"], ...(log.meta.has_signals ? [["firewall", "Firewall"]] : [])];
  const value = (u, key) => key === "firewall" ? severity(u) : u[key];
  let sort = "calls", direction = -1;
  const draw = () => {
    const rows = users.slice().sort((a, b) => (value(a, sort) > value(b, sort) ? 1 : -1) * direction);
    container.innerHTML = `<table><thead><tr>${columns.map(([key, label, cls = ""]) => `<th data-sort="${key}" class="${cls}">${label}${sort === key ? (direction > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}<th>Activity</th></tr></thead>
      <tbody>${rows.map((u) => `<tr data-href="${esc(userLink(u.user))}">
        <td class="nowrap"><span class="dot" style="background:${deptColor(u.dept)}"></span><b>${esc(u.user)}</b>${u.is_system ? ' <span class="badge out">system</span>' : ""}</td>
        <td class="muted">${esc(u.dept)}</td><td class="num">${fmt(u.calls)}</td><td class="num">${fmt(u.sessions)}</td>
        <td class="num">${fmt(u.tokens)}</td><td class="num">${u.active_days}</td><td class="muted nowrap" title="${dateTime(u.last_seen)} UTC">${shortDate(u.last_seen.slice(0, 10))}</td>
        ${log.meta.has_signals ? `<td class="nowrap">${fwBadges(u.firewall) || badge(u.max_level)}</td>` : ""}
        <td>${spark(days, u.by_day, deptColor(u.dept))}</td></tr>`).join("")}</tbody></table>`;
    $$("th[data-sort]", container).forEach((th) => th.addEventListener("click", () => {
      direction = sort === th.dataset.sort ? -direction : -1; sort = th.dataset.sort; draw();
    }));
    bindRows(container);
  };
  draw();
}
