/* Every session (#/sessions) and message search (#/search?q=). */
import { $, api, esc, log, parseHash, sessionLink } from "../state.js";
import { bindPickers, bindRows, dateTime, levelPicker, mark, sessionsTable } from "../ui.js";

const SHOWN = 500;

export async function viewSessions(view) {
  const rows = await api("sessions", { level: parseHash().q.level });
  view.innerHTML = `<div class="head"><h1>Sessions <small>${rows.length > SHOWN ? `newest ${SHOWN} of ${rows.length}` : rows.length} · newest first</small></h1>${log.meta.has_signals ? levelPicker() : ""}</div>
    <section class="card" id="sessions"></section>`;
  bindPickers(view);
  sessionsTable($("#sessions"), rows.slice(0, SHOWN), { showUser: true });
}

export async function viewSearch(view) {
  const text = parseHash().q.q || "";
  $("#q").value = text;
  const rows = await api("search", { q: text });
  view.innerHTML = `<h1>Search <small>${rows.length === 100 ? "the newest 100" : rows.length} session${rows.length === 1 ? "" : "s"} where a message contains “${esc(text)}”</small></h1>
    <section class="card"><table><thead><tr><th>When</th><th>User</th><th>First said by</th><th>Message</th><th class="num">Messages</th></tr></thead><tbody>
    ${rows.map((r) => `<tr data-href="${esc(sessionLink(r.session, r.id))}"><td class="muted nowrap">${dateTime(r.ts)}</td><td class="nowrap">${esc(r.user)}</td>
      <td class="muted nowrap">${esc({ user: "user / agent", assistant: "LLM", tool: "tool result" }[r.role] || r.role)}</td><td class="wrap">${mark(r.snippet, { [text.toLowerCase()]: "" })}</td><td class="num">${r.hits}</td></tr>`).join("")
      || `<tr><td colspan="5" class="empty">${text.length < 2 ? "Type at least two characters." : "No message contains this."}</td></tr>`}</tbody></table></section>`;
  bindRows(view);
}
