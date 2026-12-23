// A complete small run: an invented notes app, a stand-in receiver, a worker process.
// Usage: node example.mjs <directory whose node_modules has @playwright/test or playwright>
import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createRecorder } from "./recorder.mjs";

const require = createRequire(process.argv[2] + "/package.json");
let pw; try { pw = require("@playwright/test"); } catch { pw = require("playwright"); }
const here = import.meta.dirname, SECRET = "sk-example-9f27c1", INPUT_SECRET = "in-example-51d0aa";
const listen = s => new Promise(r => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
const until = async (what, f, ms = 10000) => {
  for (const t = Date.now(); Date.now() - t < ms;) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 50)); }
  throw Error("시간 초과: " + what);
};

let rec, browser, worker;
const received = [];
const receiver = http.createServer(async (q, r) => {
  const t = Date.now(); let body = ""; for await (const c of q) body += c;
  received.push(body); r.writeHead(204).end();
  rec.add("net", { src: "앱 → 가짜 수신기", method: q.method, url: q.url, status: 204, ms: Date.now() - t, sent: JSON.parse(body) }, t);
});
const receiverUrl = await listen(receiver);
const app = http.createServer(async (q, r) => {
  if (q.url === "/api/notes" && q.method === "POST") {
    if (q.headers["x-user"] !== "me") return r.writeHead(401).end("{}");
    let body = ""; for await (const c of q) body += c;
    await fetch(receiverUrl + "/hook", { method: "POST", body });
    return r.writeHead(201, { "content-type": "application/json" }).end(body);
  }
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end(`<!doctype html><title>메모</title><body style="font:18px system-ui;padding:32px"><h1>메모</h1>
<label>내용 <input id=n></label> <button id=b>저장</button><ul id=l></ul>
<p>발급된 값 <code data-e2e-mask>${SECRET}</code> <input data-e2e-mask aria-label="복사할 값" value="${INPUT_SECRET}"></p>
<script>b.onclick=async()=>{const text=n.value;const r=await fetch("/api/notes",{method:"POST",headers:{"x-user":"me"},body:JSON.stringify({text})});
if(r.ok){const i=document.createElement("li");i.textContent=text;l.append(i);console.log("저장했다")}}</script>`);
});
const url = await listen(app);

try {
  browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  rec = await createRecorder(page, { rrweb: here + "/rrweb-record.js", title: "메모 저장 로컬 e2e" });
  rec.start();
  rec.add("user", { text: "구성원(예시)" });
  await page.goto(url + "/");

  rec.step("워커를 켠다");
  worker = spawn(process.execPath, ["-e", "console.log('ready');setInterval(()=>{},1e3)"], { stdio: ["ignore", "pipe", "pipe"] });
  rec.log("워커", worker.stdout); rec.log("워커", worker.stderr);
  await until("워커 준비", () => rec.items.some(x => x.kind === "log" && x.text === "ready"));

  rec.step("메모를 쓰고 저장한다");
  await page.getByLabel("내용").pressSequentially("첫 메모", { delay: 80 });
  await page.getByRole("button", { name: "저장" }).click();
  await page.getByRole("listitem").waitFor();
  rec.check("저장하면 목록에 보인다", (await page.getByRole("listitem").innerText()) === "첫 메모");
  rec.check("수신기에 한 번 도착한다", received.length === 1, `${received.length}건`, ["메모를 저장하면 수신기에 도착한다", `${received.length}건`]);
  await page.waitForTimeout(6000);
  rec.check("다시 보내지 않는다", received.length === 1, "6초 동안 추가 0건");

  rec.step("로그인하지 않고 저장한다");
  const no = await rec.request(url + "/api/notes", { method: "POST", body: "{}", src: "외부 호출", show: v => ({ req: "x-user 없음", res: v.json }) });
  rec.check("거절한다", no.status === 401, String(no.status), ["로그인하지 않으면 저장하지 못한다", String(no.status)]);
} catch (e) {
  rec?.check("실행이 끝까지 갔다", false, e.message.slice(0, 500));
} finally {
  if (rec?.events.length) console.log(rec.save(here + "/replay", { url, note: "받는 쪽은 가짜 수신기다.", secrets: { "발급된 값": SECRET, "복사할 값": INPUT_SECRET } }));
  worker?.kill(); await browser?.close(); app.close(); receiver.close();
}
