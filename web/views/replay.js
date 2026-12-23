/* Replay: hide every message of the session, then reveal them one by one, paced by their length, with the
   strip's playhead following. Space plays or pauses, ← → step, Esc shows everything again. */
import { $, $$ } from "../state.js";
import { smooth } from "../ui.js";

let current = null;
export function stopReplay() { if (current) current.stop(); }

export function startReplay(view, strip) {
  stopReplay();
  const beats = $$("[data-beat]", view), last = beats.length - 1;
  let at = -1, timer = null, speed = 1;
  const bar = document.createElement("div");
  bar.className = "replay-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Replay");
  bar.innerHTML = `<button class="icon" data-do="back" title="Back one message (←)">⏮</button><button class="btn" data-do="toggle" title="Play / pause (space)">❚❚</button>
    <button class="icon" data-do="forward" title="Forward one message (→)">⏭</button><input type="range" min="-1" max="${last}" value="-1" aria-label="Position"><span class="mono"></span>
    <div class="seg">${[1, 2, 4, 8].map((x) => `<button data-speed="${x}">${x}×</button>`).join("")}</div><button class="icon" data-do="stop" title="Show everything (Esc)">✕</button>`;
  view.append(bar);

  function show(n) {
    at = Math.max(-1, Math.min(n, last));
    beats.forEach((b, i) => { b.classList.toggle("pending", i > at); b.classList.toggle("now", i === at); });
    $$(".step", view).forEach((step) => step.classList.toggle("pending", !step.querySelector("[data-beat]:not(.pending)")));
    const step = at < 0 ? -1 : Number(beats[at].closest(".step").dataset.step);
    strip.setPlayhead(step, at >= 0 && beats[at].dataset.beat === "in");
    if (at >= 0) beats[at].scrollIntoView({ block: "end", behavior: smooth() });   // newest at the bottom, like a chat
    $("input", bar).value = at;
    $(".mono", bar).textContent = `${at + 1} / ${last + 1}` + (step < 0 ? "" : ` · call ${step + 1}`);
  }
  function pause() { clearTimeout(timer); timer = null; $("[data-do=toggle]", bar).textContent = "▶"; }
  function tick() {
    if (at >= last) return pause();
    show(at + 1);
    timer = setTimeout(tick, (700 + Math.min(beats[at].textContent.length * 12, 2600)) / speed);
  }
  const actions = {
    toggle() { if (timer) return pause(); if (at >= last) show(-1); $("[data-do=toggle]", bar).textContent = "❚❚"; timer = setTimeout(tick, 300); },
    back() { pause(); show(at - 1); },
    forward() { pause(); show(at + 1); },
    stop() {
      clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("replaying");
      $$(".pending, .now", view).forEach((el) => el.classList.remove("pending", "now"));
      strip.setPlayhead(-1);
      bar.remove();
      current = null;
    },
  };
  function onKey(e) {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && !bar.contains(e.target)) return;
    const action = { " ": "toggle", ArrowLeft: "back", ArrowRight: "forward", Escape: "stop" }[e.key];
    if (action) { e.preventDefault(); actions[action](); }
  }
  function setSpeed(x) { speed = x; $$("[data-speed]", bar).forEach((b) => b.classList.toggle("on", Number(b.dataset.speed) === x)); }
  bar.addEventListener("click", (e) => { const { do: action, speed: x } = e.target.dataset; if (action) actions[action](); if (x) setSpeed(Number(x)); e.target.blur(); });
  $("input", bar).addEventListener("input", (e) => { pause(); show(Number(e.target.value)); });
  document.addEventListener("keydown", onKey);
  document.body.classList.add("replaying");
  $(".strip", view).style.top = $(".top").offsetHeight + "px";   // the strip sticks just under the header
  current = actions;
  setSpeed(1);
  show(-1);
  actions.toggle();
}
