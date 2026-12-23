/* Retake the README's pictures from the running console (maintainers only; the console itself needs no Node).

     python3 -m console &                  # the bundled demo logs on :8095
     npm i --no-save playwright            # and ffmpeg on the PATH
     node tools/capture.js [readme|tour|video]     # default: readme and tour

   readme -> explainers/img/*.png    tour -> explainers/tour.webp, one real drill-down with captions
   video  -> explainers/video/public/*.png, the screens of the Remotion video */
const { chromium } = require("playwright"), { execFileSync } = require("child_process"), fs = require("fs"), os = require("os"), path = require("path");
const URL = "http://127.0.0.1:8095/#", OUT = path.join(__dirname, "..", "explainers");
const DAY = "/?db=vxc-day-2026-11-13", SESSION = "/s/6c2bdf203eed?db=vxc-day-2026-11-13", DEAL = "/s/b0e0ed372b2d?db=vxc-day-2026-11-13";
const scrollTo = (selector) => (page) => page.evaluate((s) => window.scrollBy(0, document.querySelector(s).closest(".card, .step").getBoundingClientRect().top - 70), selector);

async function open(context, hash) {
  const page = await context.newPage();
  page.on("pageerror", (e) => { throw e; });
  await page.goto(URL + hash);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300);
  return page;
}

const bottom = (page) => page.evaluate(() => window.scrollTo(0, 1e6));
const replayTo = (beat) => async (page) => {
  await page.click("#replay");
  await page.keyboard.press(" ");
  for (let i = 0; i < beat; i++) await page.keyboard.press("ArrowRight");
};
const nothing = async () => {};
const README = {
  options: { viewport: { width: 1180, height: 700 }, deviceScaleFactor: 2 }, folder: "img",
  shots: { "day-timeline": [DAY, scrollTo("#timeline")], "tool-cards": [SESSION, scrollTo(".step")], "blocked-call": [SESSION, bottom],
    replay: [SESSION, replayTo(11)], compare: ["/compare", nothing], galaxy: ["/galaxy", (p) => p.waitForTimeout(2500)] },
};
const VIDEO = {
  options: { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, colorScheme: "dark" }, folder: "video/public",
  shots: { overview: ["/", nothing], day: [DAY, scrollTo("#timeline")], "session-top": [DEAL, nothing], tools: [DEAL, scrollTo(".step")],
    blocked: [SESSION, bottom], compare: ["/compare", nothing], galaxy: ["/galaxy", (p) => p.waitForTimeout(2500)],
    r1: [SESSION, replayTo(1)], r2: [SESSION, replayTo(4)], r3: [SESSION, replayTo(8)], r4: [SESSION, replayTo(13)], r5: [SESSION, replayTo(15)] },
};

async function stills(browser, { options, folder, shots }) {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  await Promise.all(Object.entries(shots).map(async ([name, [hash, prepare]]) => {
    const page = await open(context, hash);
    await prepare(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, folder, name + ".png") });
    await page.close();
  }));
}

async function tour(browser) {
  const frames = fs.mkdtempSync(path.join(os.tmpdir(), "tour-")), list = [];
  const context = await browser.newContext({ viewport: { width: 1180, height: 700 }, reducedMotion: "reduce" });
  const page = await open(context, "/");
  let mouse = [560, 300];
  // the caption and the pointer are drawn over the page; everything else is the console itself
  const overlay = (caption) => page.evaluate(([text, [x, y]]) => {
    let o = document.getElementById("tour");
    if (!o) document.body.append(o = Object.assign(document.createElement("div"), { id: "tour", style: "pointer-events:none" }));
    o.innerHTML = `<div style="position:fixed;z-index:99;left:0;right:0;bottom:0;padding:13px 24px;background:#10182b;color:#fff;font:600 19px system-ui"></div>
      <svg style="position:fixed;z-index:99;left:${x}px;top:${y}px" width="22" height="26" viewBox="0 0 16 20"><path d="M1 1v14l4-3.4 2.6 6 2.6-1.1-2.6-5.9H13z" fill="#111" stroke="#fff" stroke-width="1.3"/></svg>`;
    o.firstChild.textContent = text;
    document.querySelector(".replay-bar")?.style.setProperty("bottom", "64px");
  }, [caption, mouse]);
  const frame = async (ms, caption) => {
    await overlay(caption);
    const file = path.join(frames, `${list.length}.png`);
    await page.screenshot({ path: file });
    list.push(`file '${file}'\nduration ${ms / 1000}`);
  };
  const click = async (locator, caption) => {
    const box = await locator.boundingBox(), from = mouse, to = [box.x + box.width / 2, box.y + Math.min(box.height / 2, 200)];
    for (let i = 1; i <= 6; i++) { const k = i / 6, e = k * k * (3 - 2 * k); mouse = from.map((v, j) => v + (to[j] - v) * e); await frame(60, caption); }
    await frame(350, caption);
    await locator.click({ force: true });
    await page.waitForTimeout(600);
    await page.evaluate(() => (document.getElementById("tip").hidden = true));
  };

  const all = "Four weeks of agent traffic, straight from the proxy's log";
  await frame(1800, all);
  await click(page.locator("#series .bar").nth(9), all);
  await scrollTo("#timeline")(page);
  const day = "One day: a row per user, a bar per session, red where the firewall stepped in";
  await frame(2200, day);
  const lane = await page.evaluate(() => [...document.querySelectorAll("#timeline .lane-label")].findIndex((t) => t.textContent === "james-okafor"));
  const laneY = (await page.locator("#timeline .lane-label").nth(lane).boundingBox()).y;
  const bars = await page.locator("#timeline .seg-bar").all(), red = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--block").trim());
  for (const bar of bars) {
    const box = await bar.boundingBox();
    if (Math.abs(box.y - laneY) < 12 && (await bar.getAttribute("fill")) === red) { await click(bar, day); break; }
  }
  const session = "One session, read as a conversation";
  await page.evaluate(() => window.scrollTo(0, 0));
  await frame(1600, session);
  await click(page.locator("#replay"), session);
  await page.keyboard.press(" ");
  await page.evaluate(() => document.activeElement.blur());
  const beats = await page.locator("[data-beat]").count();
  for (let i = Number((await page.textContent(".replay-bar .mono")).split(" ")[0]); i < beats; i++) {
    await page.keyboard.press("ArrowRight");
    await frame(i === beats - 1 ? 3800 : 650, i < beats - 2 ? "Replay it message by message" : "The message that was blocked, and the words that did it");
  }
  await page.keyboard.press("Escape");
  await page.evaluate(() => (location.hash = "/compare"));
  await page.waitForTimeout(700);
  await frame(2800, "What changed? The newest week against the one before");
  const script = path.join(frames, "list.txt");
  fs.writeFileSync(script, list.join("\n") + "\n" + list.at(-1).split("\n")[0]);
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", script, "-fps_mode", "vfr", "-c:v", "libwebp_anim", "-quality", "82", "-loop", "0", path.join(OUT, "tour.webp")]);
  fs.rmSync(frames, { recursive: true });
}

(async () => {
  const browser = await chromium.launch({ args: ["--enable-webgl", "--ignore-gpu-blocklist"] }), what = process.argv[2];
  if (!what || what === "readme") await stills(browser, README);
  if (!what || what === "tour") await tour(browser);
  if (what === "video") await stills(browser, VIDEO);
  await browser.close();
})();
