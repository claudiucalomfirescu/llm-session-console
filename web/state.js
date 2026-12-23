/* What every view shares: the hash that holds all state, the API, and HTML escaping.

   Filters live in the hash query (?db=&from=&to=&dept=&bucket=&system=), so every view is a link. */
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* The open log: META is /api/meta, colors maps each department to its colour. Set by the router. */
export const log = { meta: null, colors: {} };

export function parseHash() {
  const [path, query] = (location.hash.slice(1) || "/").split("?");
  return { path: path || "/", q: Object.fromEntries(new URLSearchParams(query || "")) };
}

/* A hash for `path` that keeps the current filters; `change` sets keys, and an empty value removes one. */
export function link(path, change = {}) {
  const q = Object.entries({ ...parseHash().q, ...change }).filter(([, v]) => v !== "" && v != null);
  return "#" + path + (q.length ? "?" + new URLSearchParams(q) : "");
}
export const go = (path, change) => (location.hash = link(path, change));
export const here = (change) => go(parseHash().path, change);

/* Keys that belong to one view and must not leak into the next one. */
export const VIEW_KEYS = { call: "", replay: "", level: "", topic: "", q: "" };
export const userLink = (user, change) => link("/u/" + encodeURIComponent(user), { ...VIEW_KEYS, ...change });
export const sessionLink = (session, call) => link("/s/" + encodeURIComponent(session), { ...VIEW_KEYS, call });

export function apiUrl(path, params = {}) {
  const { q } = parseHash(), shared = ["db", "from", "to", "dept", "system", "bucket"].map((k) => [k, q[k]]);
  const all = Object.entries({ ...Object.fromEntries(shared), ...params }).filter(([, v]) => v != null && v !== "");
  return "/api/" + path + "?" + new URLSearchParams(all);
}

/* A view that was left while its data was loading must not draw over the next one. */
export class Stale extends Error {}
let visit = 0;
export const newVisit = () => ++visit;
export async function api(path, params) {
  const started = visit;
  const response = await fetch(apiUrl(path, params)), data = await response.json();
  if (started !== visit) throw new Stale();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}
