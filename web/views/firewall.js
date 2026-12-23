/* Firewall findings and admin actions (#/fw), for logs that have them. */
import { css, fmt, hbars } from "../charts.js";
import { $, api, esc, here, link, log, parseHash, sessionLink } from "../state.js";
import { addDays, badge, bindPickers, bindRows, dateTime, LEVELS, picker, tile } from "../ui.js";
import { seriesChart } from "./traffic.js";

export async function viewFirewall(view) {
  const { q } = parseHash();
  if (!log.meta.has_signals) {
    view.innerHTML = `<div class="card empty"><h1 class="center">No firewall in this log</h1>
      This log comes from a proxy that only logs (K-log-schema@1): it has no <span class="mono">signals</span> table.
      Logs written by llm-proxy-firewall (K-log-schema@2) show their findings here.</div>`;
    return;
  }
  const [d, { totals, series }] = await Promise.all([api("firewall", { level: q.level, topic: q.topic }), api("overview")]);
  const counts = {}, detectors = {};
  d.topics.forEach((t) => ((counts[t.topic] = counts[t.topic] || {})[t.level] = t.n));
  d.detectors.forEach((x) => (detectors[x.detector] = (detectors[x.detector] || 0) + x.n));
  const cell = (topic, level) => {
    const n = (counts[topic] || {})[level];
    return `<td class="num">${n ? `<a href="${link("/fw", { topic, level })}" style="color:${css("--" + level)}">${n}</a>` : '<span class="muted">·</span>'}</td>`;
  };
  const row = (r, cells) => `<tr data-href="${esc(sessionLink(r.session, r.call_id))}"><td class="muted nowrap">${dateTime(r.ts)}</td>${cells}</tr>`;

  view.innerHTML = `
    <div class="head"><h1>Firewall <small>${fmt(LEVELS.reduce((n, l) => n + (totals.firewall[l] || 0), 0))} findings · ${d.actions.length} admin actions</small></h1>
      ${q.topic ? `<a class="btn ghost" href="${link("/fw", { topic: "" })}">Topic: ${esc(q.topic)} ✕</a>` : ""}</div>
    <div class="kpis">${LEVELS.map((l) => tile(totals.firewall[l] || 0, l, { cls: "lv-" + l })).join("")}
      ${tile(totals.blocked_calls, "calls answered by the proxy")}${tile(new Set(d.events.map((e) => e.user)).size, "users flagged")}</div>
    <div class="grid">
      <section class="card span-8"><h2>Findings over time</h2><div id="series"></div></section>
      <section class="card span-4"><h2>Topic × level</h2><table class="matrix"><thead><tr><th>Topic</th>${LEVELS.map((l) => `<th class="num">${l}</th>`).join("")}</tr></thead><tbody>
        ${Object.keys(counts).map((t) => `<tr><td><a href="${link("/fw", { topic: t, level: "" })}">${esc(t)}</a></td>${LEVELS.map((l) => cell(t, l)).join("")}</tr>`).join("")}</tbody></table>
        <h2 class="next">By detector</h2><div id="detectors"></div></section>
      <section class="card span-12"><div class="row"><h2>Findings</h2>${picker("level", ["all", ...LEVELS])}</div>
        <div class="tbl-wrap"><table><thead><tr><th>When</th><th>User</th><th>Level</th><th>Topic</th><th>Detector</th><th>What matched / why</th></tr></thead><tbody>
        ${d.events.map((e) => row(e, `<td class="nowrap">${esc(e.user)}</td><td>${badge(e.level)}</td><td>${esc(e.topic)}</td><td class="muted">${esc(e.detector)}</td>
          <td class="wrap">${esc([e.matched, e.rationale || e.rule].filter(Boolean).join(": ").slice(0, 160))}</td>`)).join("") || '<tr><td colspan="6" class="empty">No findings match.</td></tr>'}</tbody></table></div></section>
      <section class="card span-12"><h2>Admin actions (automatic and manual)</h2>
        <div class="tbl-wrap"><table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>User</th><th>Topic</th><th>Reason</th></tr></thead><tbody>
        ${d.actions.map((a) => row(a, `<td class="nowrap">${esc(a.actor)}</td><td><span class="badge out">${esc(a.action)}</span></td><td class="nowrap">${esc(a.user)}</td><td>${esc(a.topic)}</td>
          <td class="wrap">${esc((a.reason || "").slice(0, 140))}</td>`)).join("") || '<tr><td colspan="6" class="empty">None.</td></tr>'}</tbody></table></div></section>
    </div>`;
  const week = q.bucket === "week";
  seriesChart($("#series"), series, "firewall", (r) => here({ from: r.bucket, to: week ? addDays(r.bucket, 6) : r.bucket, range: "custom", bucket: "" }), 340);
  hbars($("#detectors"), Object.entries(detectors).sort((a, b) => b[1] - a[1]).map(([key, value]) => ({ key, value })));
  bindPickers(view);
  bindRows(view);
}
