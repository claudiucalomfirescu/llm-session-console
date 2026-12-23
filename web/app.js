/* Session Console: the header controls and the router. Each view is a module in views/.

   #/                 all traffic                    #/u/<user>       one user
   #/sessions         every session                  #/s/<session>    one session as a conversation, with replay
   #/fw               firewall findings              #/compare        two periods or two users side by side
   #/galaxy           the same hierarchy in 3D       #/search?q=…     sessions where a message contains the text */
import { fmt, shortDate } from "./charts.js";
import { csvUrl, saveCsv, saveHtml } from "./export.js";
import { $, $$, api, apiUrl, esc, go, here, link, log, newVisit, parseHash, sessionLink, Stale, userLink } from "./state.js";
import { addDays, dayLabel } from "./ui.js";
import { viewCompare } from "./views/compare.js";
import { viewFirewall } from "./views/firewall.js";
import { viewSearch, viewSessions } from "./views/lists.js";
import { stopReplay } from "./views/replay.js";
import { viewSession } from "./views/session.js";
import { viewTraffic } from "./views/traffic.js";

const view = $("#view");
const DEPT_COLORS = ["#4e79a7", "#f28e2b", "#59a14f", "#b07aa1", "#76b7b2", "#edc948", "#ff9da7", "#9c755f", "#e15759", "#bab0ac"];
const ALL_DATES = { from: "", to: "", range: "" };

// ---- router --------------------------------------------------------------------------------------------
const ROUTES = [
  ["/u/", "traffic", (user) => viewTraffic(view, user)],
  ["/s/", "sessions", (session) => viewSession(view, session)],
  ["/sessions", "sessions", () => viewSessions(view)],
  ["/search", "sessions", () => viewSearch(view)],
  ["/fw", "fw", () => viewFirewall(view)],
  ["/compare", "compare", () => viewCompare(view)],
  ["/galaxy", "galaxy", viewGalaxy],
  ["/", "traffic", () => viewTraffic(view)],
];
const matchRoute = (path) => ROUTES.find(([prefix]) => path.startsWith(prefix));
let galaxy = null;

async function route() {
  newVisit();
  stopReplay();
  if (galaxy) galaxy.unmount();
  $("#tip").hidden = true;
  const { path } = parseHash(), [prefix, tab, show] = matchRoute(path), arg = decodeURIComponent(path.slice(prefix.length));
  try {
    log.meta = await api("meta");
    log.colors = Object.fromEntries(log.meta.depts.map((d, i) => [d, DEPT_COLORS[i % DEPT_COLORS.length]]));
    drawHeader(tab);
    drawCrumbs(prefix, arg);
    await show(arg);
  } catch (e) {
    if (e instanceof Stale) return;
    view.innerHTML = `<div class="card empty">Could not load this view: ${esc(e.message)}</div>`;
    console.error(e);
  }
}

async function viewGalaxy() {
  view.innerHTML = '<div class="galaxy-wrap" id="galaxy"><div class="empty">Loading the galaxy…</div></div>';
  const [data, module] = await Promise.all([api("galaxy"), import("./galaxy.js")]);
  galaxy = module;
  galaxy.mount($("#galaxy"), data, { loadSession: (id) => api("session/" + encodeURIComponent(id)),
    openUser: (u) => (location.hash = userLink(u)), openSession: (s, call) => (location.hash = sessionLink(s, call)) });
}

// ---- header and breadcrumb -------------------------------------------------------------------------------
function drawHeader(tab) {
  const { path, q } = parseHash();
  $("#db").value = log.meta.name;
  $("#system").checked = q.system === "1";
  $("#range").value = q.range || (q.from || q.to ? "custom" : "all");
  $("#custom").hidden = $("#range").value !== "custom";
  $("#from").value = q.from || ""; $("#to").value = q.to || "";
  $$("#bucket button").forEach((b) => b.classList.toggle("on", (q.bucket || "day") === b.dataset.bucket));
  $("#csv").hidden = !csvUrl();
  $("#export").hidden = path === "/galaxy";
  $$(".tabs a").forEach((a) => {
    a.classList.toggle("on", a.dataset.tab === tab);
    a.href = link(a.dataset.path, { call: "", replay: "", level: "", topic: "", q: "", user: "", metric: "", vs_from: "", vs_to: "", vs_user: "" });
  });
}

function drawCrumbs(prefix, arg) {
  const { q } = parseHash(), chips = [];
  if (q.from || q.to) chips.push([q.from === q.to ? dayLabel(q.from) : `${q.from ? shortDate(q.from) : "start"} – ${q.to ? shortDate(q.to) : "end"}`, "dates"]);
  if (q.dept) chips.push([q.dept, "dept"]);
  const place = { "/u/": esc(arg), "/s/": `<span id="crumb-up"></span>session ${esc(arg.slice(0, 14))}`, "/sessions": "Sessions", "/search": "Search", "/fw": "Firewall", "/compare": "Compare", "/galaxy": "Galaxy 3D" }[prefix];
  $("#crumbs").innerHTML = [`<a href="${link("/")}">All traffic</a>`, ...(place ? [place] : [])].join('<span class="sep">›</span>')
    + chips.map(([label, key]) => `<span class="chip">${esc(label)}<button data-clear="${key}" title="Clear">✕</button></span>`).join("")
    + `<span class="muted source">users from <b>${esc(log.meta.identity)}</b>${log.meta.has_signals ? "" : " · no firewall in this log"}</span>
      <button class="live" id="live" hidden></button>`;
  $$("[data-clear]").forEach((b) => b.addEventListener("click", () => here(b.dataset.clear === "dates" ? ALL_DATES : { dept: "" })));
}

$("#range").addEventListener("change", (e) => {
  const v = e.target.value, { first, last } = log.meta;
  here(v === "all" ? ALL_DATES : v === "custom" ? { range: v, from: first, to: last } : { range: v, from: addDays(last, 1 - Number(v)), to: last });
});
$("#from").addEventListener("change", (e) => here({ range: "custom", from: e.target.value }));
$("#to").addEventListener("change", (e) => here({ range: "custom", to: e.target.value }));
$("#system").addEventListener("change", (e) => here({ system: e.target.checked ? "1" : "" }));
$("#db").addEventListener("change", (e) => (location.hash = "/?" + new URLSearchParams({ db: e.target.value })));
$$("#bucket button").forEach((b) => b.addEventListener("click", () => here({ bucket: b.dataset.bucket === "day" ? "" : b.dataset.bucket })));
$("#searchform").addEventListener("submit", (e) => { e.preventDefault(); go("/search", { q: $("#q").value.trim() }); });
$("#csv").addEventListener("click", () => { saveCsv(); $("#export").open = false; });
$("#html").addEventListener("click", () => { stopReplay(); saveHtml(); $("#export").open = false; });
$("#modal-close").addEventListener("click", () => $("#modal").close());
document.addEventListener("click", (e) => { if (!$("#export").contains(e.target)) $("#export").open = false; });
document.addEventListener("keydown", (e) => { if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); $("#q").focus(); } });

// ---- theme -------------------------------------------------------------------------------------------------
const root = document.documentElement;
try { root.dataset.theme = localStorage.getItem("console-theme") || ""; } catch (e) { /* private mode */ }
$("#theme").addEventListener("click", () => {
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("console-theme", root.dataset.theme); } catch (e) { /* private mode */ }
  route();   // charts take their colours from the theme when they are drawn
});

// ---- live: say when the proxy has written more, and let the reader decide when to redraw ----------------------
setInterval(async () => {
  if (document.hidden || !log.meta) return;
  const { name, calls } = log.meta, now = await fetch(apiUrl("meta")).then((r) => r.json()).catch(() => null);
  if (!now || now.name !== name || log.meta.name !== name || !$("#live")) return;
  $("#live").hidden = now.calls <= calls;
  $("#live").textContent = `${fmt(now.calls - calls)} new call${now.calls - calls === 1 ? "" : "s"} · show`;
}, 5000);
$("#crumbs").addEventListener("click", (e) => { if (e.target.id === "live") route(); });

// ---- start -----------------------------------------------------------------------------------------------------
let lastPath = null, resizing;
async function visit() {
  const { path } = parseHash();
  await route();
  if (lastPath !== null && path !== lastPath && !parseHash().q.call) window.scrollTo(0, 0);
  lastPath = path;
}
window.addEventListener("hashchange", visit);
window.addEventListener("resize", () => {   // charts redraw at the new width; a session may be mid-replay and the galaxy resizes itself
  clearTimeout(resizing);
  resizing = setTimeout(() => !["/s/", "/galaxy"].includes(matchRoute(parseHash().path)[0]) && route(), 250);
});
const { dbs } = await (await fetch("/api/dbs")).json();
$("#db").innerHTML = dbs.map((d) => `<option value="${esc(d.name)}">${esc(d.name)} (${fmt(d.calls)} calls)</option>`).join("");
visit();
