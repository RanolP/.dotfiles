// Opens replay/ the way an artifact serves it and exercises the viewer. Exits 1 on any problem.
// Usage: node view.mjs <directory whose node_modules has @playwright/test or playwright>
// Reads ./replay, writes screenshots to ./view.
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(process.argv[2] + "/package.json");
let pw; try { pw = require("@playwright/test"); } catch { pw = require("playwright"); }
const dir = import.meta.dirname + "/replay/", out = import.meta.dirname + "/view/";
mkdirSync(out, { recursive: true });

const problems = [], expect = (ok, what) => { if (!ok) problems.push(what); };
expect(!/\{\{[A-Z]+\}\}/.test(readFileSync(dir + "index.html", "utf8")), "index.html still has a {{PLACEHOLDER}}");
const [meta, ...items] = JSON.parse(readFileSync(dir + "timeline.json", "utf8"));
const events = JSON.parse(readFileSync(dir + "events.json", "utf8"));
const total = meta.end - meta.start, steps = items.filter(x => x.kind === "step");
expect(steps.length, "timeline.json has no step");
const keys = items.filter(x => x.key);
expect(keys.length <= 10, `${keys.length} key events; keep the ones that decide the result, 10 at most`);
expect(keys.every(x => Array.isArray(x.key) && x.key.length <= 2 && x.key.every(v => v && typeof v === "string")), 'a key is not ["one sentence", "short value"]');
// The same rule the viewer uses to find idle stretches.
const beats = [...items.map(x => x.t), ...events.filter(e => e.type === 3 && e.data.source !== 0).map(e => e.timestamp - meta.start), total].sort((a, b) => a - b);
const gap = beats.findIndex((t, i) => beats[i + 1] - t > 4000);

const types = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json" };
const server = createServer((q, r) => {
  const f = dir + (q.url.slice(1).split("?")[0] || "index.html");
  if (!existsSync(f)) return r.writeHead(404).end();
  r.writeHead(200, { "content-type": types[f.split(".").pop()] + ";charset=utf-8", "content-security-policy": "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval' https://fonts.googleapis.com https://fonts.gstatic.com" }).end(readFileSync(f));
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await pw.chromium.launch();

const visit = async ([name, width, height, colorScheme]) => {
  const p = await browser.newPage({ viewport: { width, height }, colorScheme });
  const bad = (ok, what) => expect(ok, `${name}: ${what}`);
  p.on("console", m => /error|warn/.test(m.type()) && bad(false, "console " + m.text().slice(0, 200)));
  p.on("pageerror", e => bad(false, String(e)));
  p.on("requestfailed", r => bad(false, "request failed " + r.url().slice(0, 90)));
  const load = async () => {
    await p.goto(url, { timeout: 10000, waitUntil: "commit" });
    await p.waitForFunction(() => window.__replay, null, { timeout: 15000 });
  };
  await load();
  const now = () => p.evaluate(() => __replay.now), seek = t => p.evaluate(t => __replay.seek(t), t);
  const shot = async n => { await p.waitForTimeout(250); await p.screenshot({ path: `${out}${name}-${n}.png` }); };
  const [x, y] = await p.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
  bad(x <= 0, `overflows sideways by ${x}px`);
  if (width > 900) bad(y <= 0, `overflows down by ${y}px`);

  if (name !== "wide") { await seek(steps.at(-1)?.t ?? 0); return shot("last-step"); }

  // On a fresh page, a seek to before the first recorded screen makes rrweb drop that screen unless the viewer clamps the time.
  const screenAfter = async from => {
    await load(); await seek(from); await seek(total / 2);
    return p.evaluate(() => { const d = document.querySelector("#fit iframe").contentDocument; return d.body.innerText + [...d.querySelectorAll("input,textarea")].map(e => e.value).join("|"); });
  };
  bad(await screenAfter(0) === await screenAfter(total), "the same moment looks different after going back to the start");

  await load();
  bad((await p.locator("[role=tab][aria-selected=true]").innerText() === "핵심") === keys.length > 0, "the key tab is not first exactly when there are key events");
  if (keys.length) {
    const flash = p.locator("#flash");
    for (const [i, k] of keys.entries()) {
      await seek(k.t + 1);
      // Two key events at the same moment show the later one.
      if (!(keys[i + 1]?.t <= k.t + 1)) bad(await flash.isVisible() && (await flash.innerText()).includes(k.key[0]), `key event ${i + 1} is not shown over the screen`);
      await shot(`key${i + 1}`);
    }
    if (keys.at(-1).t + 3100 < total) { await seek(keys.at(-1).t + 3100); bad(!await flash.isVisible(), "the last key event stays over the screen"); }
  }

  for (const [i, s] of steps.entries()) { await seek((steps[i + 1]?.t ?? total + 1) - 1); await shot(`step${i + 1}`); }
  bad(await p.evaluate(() => document.querySelector("#fit iframe").contentDocument.body.innerText.trim().length > 0), "the replayed screen is empty at the end");

  for (let i = 0; i < await p.locator("[role=tab]").count(); i++) {
    await p.click(`#tab${i}`);
    const rows = p.locator(`#${await p.locator(`#tab${i}`).getAttribute("aria-controls")} button.row`), n = await rows.count();
    if (n) {
      const row = rows.nth(n >> 1), label = await row.locator("time").innerText();
      await row.click();
      const at = await now(), clock = `${Math.floor(at / 60000)}:${String(Math.floor(at / 1000) % 60).padStart(2, "0")}`;
      bad(clock === label || at % 1000 < 31, `tab ${i}: pressing the ${label} entry moved to ${clock}`);
    }
    await shot(`tab${i}`);
  }
  const box = await p.locator("#lanes").boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + 20);
  bad(Math.abs(await now() - total / 2) < total * 0.02 + 100, "pressing the middle of the timeline did not move there");

  if (gap >= 0) {
    await seek(beats[gap] + 100); await p.click("#play"); await p.waitForTimeout(700);
    bad(await now() > beats[gap + 1] - 900, "an idle stretch was not skipped"); await p.click("#play");
  }
  if (total > 6000) {
    await p.uncheck("#skip"); await p.selectOption("#speed", "4"); await seek(0);
    await p.click("#play"); await p.waitForTimeout(1000); const at = await now(); await p.click("#play");
    bad(at > 2500, `4x speed played ${at} ms in one second`);
  }
  await seek(total - 1000); await p.click("#play");
  await p.waitForFunction(() => __replay.now === __replay.total && document.querySelector("#play").ariaLabel === "재생", null, { timeout: 8000 })
    .catch(() => bad(false, "playback did not reach the end"));
};
await Promise.all([["wide", 1440, 900, "light"], ["dark", 1280, 760, "dark"], ["mid", 700, 900, "light"], ["phone", 390, 844, "dark"]]
  .map(v => visit(v).catch(e => problems.push(`${v[0]}: ${e.message.slice(0, 300)}`))));
await browser.close(); server.close();
console.log(problems.length ? "FAIL\n" + [...new Set(problems)].join("\n") : `PASS ${steps.length} steps, ${(total / 1000).toFixed(1)} s; look at ${out}`);
process.exitCode = problems.length ? 1 : 0;
