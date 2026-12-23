/* Share a view without sharing the log: the page as one self-contained HTML file, or its table as CSV. */
import { $, $$, apiUrl, esc, parseHash } from "./state.js";

function download(name, href) {
  const a = Object.assign(document.createElement("a"), { href, download: name });
  a.click();
}

/* The CSV behind the current view, if it has a table. */
export function csvUrl() {
  const { path, q } = parseHash(), user = path.startsWith("/u/") ? decodeURIComponent(path.slice(3)) : undefined;
  const table = { "/": "users", "/sessions": "sessions", "/fw": "firewall", "/search": "search" }[path] || (user && "sessions");
  return table && apiUrl(table, { user, level: q.level, topic: q.topic, q: q.q, format: "csv" });
}
export const saveCsv = () => download("", csvUrl());

/* Charts are inline SVG and details are native, so the copy needs no script. Links back into the console are dropped. */
export async function saveHtml() {
  const css = await (await fetch("app.css")).text(), page = $("#view").cloneNode(true), title = [...$("h1", page).childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ") || "Session Console";
  $$("button, select, input, .btn, .hint, .seg", page).forEach((el) => el.remove());
  $$("a", page).forEach((a) => a.replaceWith(...a.childNodes));
  $$("[data-href]", page).forEach((el) => { delete el.dataset.href; el.removeAttribute("tabindex"); });
  const theme = document.documentElement.dataset.theme;
  const html = `<!doctype html><html lang="en"${theme ? ` data-theme="${theme}"` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${css}\n.tbl-wrap, .msg, pre.json { max-height: none; } tbody tr, svg.chart .bar { cursor: default; }</style></head>
<body><main>${page.innerHTML}<p class="muted">Exported from llm-session-console on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Contains the messages shown above.</p></main></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  download(title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) + ".html", url);
  setTimeout(() => URL.revokeObjectURL(url), 1e4);
}
