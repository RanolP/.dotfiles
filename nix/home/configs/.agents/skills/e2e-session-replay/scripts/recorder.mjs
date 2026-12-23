// Playwright 페이지를 rrweb으로 기록하고, 같은 시계(ms)로 모든 사건을 모은다.
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import https from "node:https"; import http from "node:http";

// 재생할 때 닿을 수 없는 주소(글꼴, link)를 뺀다. 남겨 두면 재생 화면이 녹화한 서버를 계속 부른다.
export function strip(events){
 const css=s=>s.replace(/@font-face\s*\{[^}]*\}/g,m=>/url\(["']?data:/.test(m)?m:"");
 const walk=n=>{if(!n||typeof n!=="object")return;if(Array.isArray(n))return n.forEach(walk);
  if(n.tagName==="link"&&n.attributes&&!n.attributes._cssText)n.attributes={};
  for(const k in n)typeof n[k]==="string"?(n[k].includes("@font-face")&&(n[k]=css(n[k]))):walk(n[k])};
 walk(events);return events}

export async function createRecorder(page,{rrweb,mask="[data-e2e-mask]",keep=u=>/\/api\//.test(u.pathname),title=""}){
 const events=[],items=[];let on=false;
 const add=(kind,o={},t=Date.now())=>{const e={t,kind,...o};if(on||kind==="step")items.push(e);return e};
 await page.exposeBinding("__rr",(_,s)=>{if(on)events.push(JSON.parse(s))});
 await page.exposeBinding("__ui",(_,o)=>add(o.kind,o,o.t));
 await page.addInitScript(readFileSync(rrweb,"utf8"));
 await page.addInitScript(mask=>{
  if(window.top!==window||location.protocol==="about:")return;
  // rrweb의 maskTextSelector는 글자만 가린다. 입력칸 값은 여기서 가린다.
  const secret=el=>el.type==="password"||el.hasAttribute("data-rr-is-password")||!!el.closest(mask);
  const start=()=>window.rrwebRecord.record({emit:e=>window.__rr(JSON.stringify(e)),maskTextSelector:mask,maskInputOptions:{input:true,textarea:true},maskInputFn:(v,el)=>secret(el)?"•".repeat(v.length):v,inlineStylesheet:true,inlineImages:true,collectFonts:false,sampling:{mousemove:40,scroll:100},slimDOMOptions:{script:true,comment:true}});
  document.readyState==="loading"?addEventListener("DOMContentLoaded",start):start();
  const label=e=>{if(e.closest(mask))return "••••";const n=e.closest("button,a,input,textarea,select,[role]")??e;return (n.getAttribute("aria-label")||n.labels?.[0]?.innerText||n.innerText||n.name||n.tagName).trim().replace(/\s+/g," ").slice(0,60)};
  addEventListener("click",e=>{if(e.detail||e.isTrusted)window.__ui({kind:"click",t:Date.now(),text:label(e.target)})},true);
  addEventListener("change",e=>{if(e.target.matches("input,textarea"))window.__ui({kind:"input",t:Date.now(),text:label(e.target),value:secret(e.target)?"••••":e.target.value})},true);
 },mask);
 page.on("framenavigated",f=>{if(f===page.mainFrame()&&f.url().startsWith("http"))add("nav",{text:new URL(f.url()).pathname})});
 page.on("console",m=>add("console",{level:m.type(),text:m.text().slice(0,2000)}));
 page.on("pageerror",e=>add("console",{level:"error",text:String(e).slice(0,2000)}));
 const done=async(r,failed)=>{const u=new URL(r.url());if(r.resourceType()!=="document"&&!keep(u))return;const g=r.timing(),res=failed?null:await r.response().catch(()=>null);
  add("net",{src:"브라우저",method:r.method(),url:u.pathname+(u.search?"?…":""),status:res?.status()??0,ms:Math.max(0,Math.round(g.responseEnd)),failed:failed?r.failure()?.errorText:undefined},Math.round(g.startTime)||Date.now())};
 page.on("requestfinished",r=>done(r));page.on("requestfailed",r=>done(r,true));
 return {items,events,add,
  start(){on=true},
  step(text){console.log("--",text);add("step",{text})},
  // key: [핵심 한 문장, 짧은 값]. 전체에서 10개 안쪽만 단다.
  check(name,ok,detail="",key){add("check",{text:name,ok:!!ok,detail:String(detail),...(key&&{key})});console.log(ok?"PASS":"FAIL",name,detail);return !!ok},
  // 브라우저 밖에서 부르는 요청도 같은 시계로 남긴다. show가 돌려주는 것만 기록한다.
  request(url,{method="GET",headers={},body,src="도구 서버",show}={}){const t=Date.now();return new Promise((ok,no)=>{const q=(url.startsWith("https")?https:http).request(url,{method,headers,rejectUnauthorized:false},r=>{let d="";r.on("data",x=>d+=x);r.on("end",()=>{let j=null;try{j=JSON.parse(d)}catch{}
   const v={status:r.statusCode,headers:r.headers,text:d,json:j};if(show!==false)add("net",{src,method,url:new URL(url).pathname,status:v.status,ms:Date.now()-t,...show?.(v)},t);ok(v)})});q.on("error",no);q.end(body)})},
  log(src,stream){let buf="";stream.on("data",x=>{buf+=x;let i;while((i=buf.indexOf("\n"))>=0){const l=buf.slice(0,i).replace(/\x1b\[[0-9;]*m/g,"").trim();buf=buf.slice(i+1);if(l)add("log",{src,text:l.slice(0,2000)})}})},
  save(dir,{secrets={},...meta}={}){if(!events.length)throw Error("화면 기록이 없다. start()를 부른 뒤에 첫 페이지를 열어야 한다.");mkdirSync(dir,{recursive:true});strip(events);events.sort((a,b)=>a.timestamp-b.timestamp);items.sort((a,b)=>a.t-b.t);
   const start=events[0].timestamp,end=Math.max(events.at(-1).timestamp,items.at(-1).t);
   const lines=a=>"[\n"+a.map(x=>JSON.stringify(x)).join(",\n")+"\n]\n";
   const out={"events.json":lines(events),"timeline.json":lines([{kind:"meta",title,start,end,...meta},...items.map(({t,...x})=>({t:Math.max(0,t-start),...x}))])};
   for(const f in out)writeFileSync(dir+"/"+f,out[f]);
   // 값은 찍지 않고 이름만 알린다. 한 번 더 이스케이프된 JSON 안의 값도 찾는다.
   const esc=v=>JSON.stringify(v).slice(1,-1);
   const leaked=Object.entries(secrets).filter(([name,v])=>{if(!v)throw Error("비밀값이 비어 있다: "+name);return Object.values(out).some(s=>[v,esc(v),esc(esc(v))].some(x=>s.includes(x)))}).map(([name])=>name);
   const checks=items.filter(x=>x.kind==="check"),failed=checks.filter(x=>!x.ok).map(x=>x.text);
   if(leaked.length||failed.length||!checks.length)process.exitCode=1;
   return {events:events.length,items:items.length,seconds:(end-start)/1000,passed:checks.length-failed.length,failed,secretsSearched:Object.keys(secrets).length,leaked}}};
}
