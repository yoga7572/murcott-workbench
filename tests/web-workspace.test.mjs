import test from "node:test";
import {REFUSALS} from "../core/refusals.mjs";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {worked} from "./patience.mjs";
import {language, shortSHA, verdictAction, diffAnchor, chatShortcut, can, counterReview, newCounters, diffPage, placeNote, spotsOf, placeSpot, sideWidth, ROOM, links, gate, coalescer} from "../web/model.mjs";
import {timeline, toolCounts, mergeItems, elapsed, lasted, age} from "../web/timeline.mjs";
import {blocks, inline, safeLink, gist} from "../web/markdown.mjs";
import {languageOf, markLine, marker} from "../web/highlight.mjs";
import en from "../web/en.mjs";
import hans from "../web/zh-Hans.mjs";
import hant from "../web/zh-Hant.mjs";

const tick = () => Promise.resolve();
test("all language files have every key and nonempty product copy",() => {
  for (const lang of [hans,hant]) {
    assert.deepEqual(Object.keys(lang).sort(),Object.keys(en).sort());
    assert.ok(Object.values(lang).every(v=>typeof v==="string" && v.trim()));
  }
  assert.equal(hant.keepCounters,"驗收，保留反例");
  assert.equal(hans.keepCounters,"验收，保留反例");
});
test("English until the owner chooses; only system follows the device",()=>{
  assert.equal(language(null,["zh-TW"]),"en");
  assert.equal(language("x",["zh-TW"]),"en");
  assert.equal(language("zh-Hans",["en"]),"zh-Hans");
  assert.equal(language("system",["de","zh-TW"]),"zh-Hant");
  assert.equal(language("system",["zh-Hans-TW"]),"zh-Hans");
  assert.equal(language("system",["de-DE"]),"en");
});
test("an inferred action is not a permission",()=>{
  assert.equal(can({stage:"idle"},"send"),false);
  assert.equal(can({actions:["open"]},"send"),false);
  assert.equal(can({actions:["open"]},"open"),true);
});
test("read counter bodies before sending seen; highlight only newly open IDs",()=>{
  const c={cand:"abc",counters:["1","2"]};
  const one={id:"1",type:"counter",cand:"abc",text:"old",open:true};
  const two={id:"2",type:"counter",cand:"abc",text:"new",open:true};
  const other={...two,id:"3",cand:"xyz"};
  assert.equal(counterReview([one],c).complete,false);
  const before=counterReview([one,{...two,open:false}],c);
  const after=counterReview([one,two,other],c);
  assert.equal(before.complete,true);assert.deepEqual(before.seen,["1"]);
  assert.deepEqual(after.seen,["1","2"]);assert.deepEqual(newCounters(before.seen,after.seen),["2"]);
  assert.equal(counterReview([one,{...two,text:null}],c).complete,false);
});
test("diff cursor never reads beyond a displayed window",()=>{
  const big=new Proxy({length:200000},{get(obj,k){if(k==="length")return obj.length;
    if(Number(k)>5)throw Error("read past page");return {k:"+",o:null,n:Number(k)+1,t:"line"};}});
  // Array proxy preserves the actual wire shape while guarding indexed access.
  const lines=new Proxy(Array(200000),{get(_arr,k){return big[k];}});
  const f={hunks:[{header:"@@",lines}]};
  const p=diffPage(f,[0,-1],4);assert.deepEqual(p.next,[0,3]);assert.equal(p.rows.length,4);
  const n=diffPage(f,p.next,3);assert.deepEqual(n.next,[0,6]);assert.equal(n.rows[0].n,4);
  assert.deepEqual(diffPage({hunks:[{header:"a",lines:[]},{header:"b",lines:[]}]}).rows,[{header:"a"},{header:"b"}]);
  assert.deepEqual(diffPage({binary:true,hunks:[]}),{rows:[],next:null});
});
test("network state keeps last update through disconnect and reconnect",()=>{
  assert.deepEqual(links(false,true,12),{status:"offline",last:12});
  assert.deepEqual(links(true,false,12),{status:"reconnecting",last:12});
  assert.deepEqual(links(true,true,24),{status:"online",last:24});
});
test("invalidations during a slow read cause exactly one trailing fresh read",async()=>{
  let release, count=0;
  const read=coalescer(async()=>{if(++count===1)await new Promise(r=>{release=r;});});
  const first=read();await tick();const p=read();read();assert.equal(p,first);release();await p;assert.equal(count,2);
  await read();assert.equal(count,3);
});
test("double submit is blocked; lost acknowledgment reuses ID and exact payload",async()=>{
  let serial=0, reject;const g=gate(()=>String(++serial)), sent=[];
  const pending=g.write("k","/one",{text:"a"},(_,b)=>{sent.push(b);return new Promise((_,r)=>{reject=r;});});
  await assert.rejects(g.write("k","/one",{text:"a"},()=>{}),{code:"busy"});
  reject(Error("lost"));await assert.rejects(pending,/lost/);
  await assert.rejects(g.write("k","/one",{text:"b"},()=>{}),{code:"uncertain"});
  await g.write("k","/one",{text:"a"},(_,b)=>{sent.push(b);});
  assert.equal(serial,1);assert.deepEqual(sent,[{text:"a",id:"1"},{text:"a",id:"1"}]);
});
test("definite stale judgment must not silently resend; reviewed snapshot gets new ID",async()=>{
  let n=0;const g=gate(()=>String(++n)), seen=[];
  const reject=(_,b)=>{seen.push(b);throw Object.assign(Error("stale"),{definite:true});};
  await assert.rejects(g.write("judge","/judge",{seen:["x"]},reject),/stale/);
  assert.equal(seen.length,1);
  await g.write("judge","/judge",{seen:["x","y"]},(_,b)=>{seen.push(b);});
  assert.deepEqual(seen,[{id:"1",seen:["x"]},{id:"2",seen:["x","y"]}]);
});

test("only deliberate shortcuts submit chat, never an IME confirmation",()=>{
  const cmd={key:"Enter",metaKey:true},ctrl={key:"Enter",ctrlKey:true};
  assert.equal(chatShortcut(cmd,false),true);
  assert.equal(chatShortcut(ctrl,false),true);
  for (const ev of [{key:"Enter"},{...cmd,isComposing:true},{...cmd,keyCode:229},{...ctrl,repeat:true},{...cmd,altKey:true}])
    assert.equal(chatShortcut(ev,false),false);
  assert.equal(chatShortcut(cmd,true),false);
});
test("diff line comments bind the true new-side source line",()=>{
  assert.deepEqual(diffAnchor("my file", {k:"+",o:null,n:92}),{path:"my file",line:92});
  assert.deepEqual(diffAnchor("f", {k:" ",o:2,n:4}),{path:"f",line:4});
  assert.equal(diffAnchor("f", {k:"-",o:91,n:null}),null);
  assert.equal(diffAnchor("f", {k:"+",n:"92"}),null);
  assert.equal(diffAnchor("f", {header:"@@"}),null);
});
test("commit previews are short and open counters make Return primary",()=>{
  assert.equal(shortSHA("0123456789abcdef"),"0123456");
  assert.equal(shortSHA(null),"");
  assert.deepEqual(verdictAction(true,"PASS"),{label:"keepCounters",primary:false});
  assert.deepEqual(verdictAction(true,"FAIL"),{label:"FAIL",primary:true});
  assert.deepEqual(verdictAction(false,"PASS"),{label:"PASS",primary:true});
  assert.deepEqual(verdictAction(false,"PASS",true),{label:"PASS",primary:false},"a failed host check also does");
  assert.equal(verdictAction(false,"FAIL",true).primary,true);
});

const web = new URL("../web/",import.meta.url), source = f => readFileSync(new URL(f,web),"utf8");
const scripts = readdirSync(web).filter(f=>/\.m?js$/.test(f));
const stated = {
  stage:["todo","working","deciding","returned","accepted","pending","opened","sent","ended","received","fault","replaced","unknown"],
  fault:["open_failed","not_sent","not_ready","awaiting_answer","send_unknown","terminal_exited","terminal_error","terminal_unreachable"],
  need:["answer","stopped","returned","deciding","working","candidate","question","delivery","denied","flag"], source:["message","code","terminal","doc","wiki"],
  term:["live","finished","unknown"], delivery:["queued","sent","unknown"], verdict:["PASS","FAIL"], status:["A","M","D","R"],
  check:["none","undeclared","queued","running","passed","failed","skipped"], evCheck:["passed","failed","skipped"], at:["free","asking","busy","review","say","sayAuthor","sayReview","in_progress","starting","gone","same_vendor"], next:["answer","stopped","returned","deciding","working","candidate","question","delivery","denied","flag"], skip:["dirty","not_head","unreadable","commit_missing","host_error"], stale:["replaced","rerun"],
  verb:["read","look","edit","run","web","other"], did:["read","look","edit","run","web","other"]
};
test("every key the page asks for, and every code the contract states, has words",()=>{
  for (const f of scripts) for (const [,k] of source(f).matchAll(/\b(?:tr|phrase|count)\("([A-Za-z_]+)"(?!\s*\+)/g)) assert.ok(k in en,f+": "+k);
  for (const [group,codes] of Object.entries(stated)) for (const c of codes) assert.ok(group+"_"+c in en,group+"_"+c);
  for (const lang of [en,hans,hant]) for (const c of REFUSALS) assert.ok(lang["err_"+c],c);
  for (const k of Object.keys(en)) for (const lang of [hans,hant])
    assert.deepEqual([...lang[k].matchAll(/\{\w+\}/g)].map(m=>m[0]).filter(v=>!en[k].includes(v)&&!k.endsWith("_one")),[],k);
});
test("the page keeps the strict policy: no inline script or style, no HTML from text, nothing loaded from elsewhere",()=>{
  const html = source("index.html");
  assert.doesNotMatch(html,/\sstyle=|<style|\son\w+=|<script(?![^>]*\ssrc=)/i);
  for (const f of scripts) assert.doesNotMatch(source(f),/innerHTML|outerHTML|insertAdjacentHTML|document\.write|setAttribute\("style"|\beval\(|new Function/,f);
  for (const f of [...scripts,"index.html","style.css"]) assert.doesNotMatch(source(f).replaceAll("http://www.w3.org/2000/svg",""),/(?:src|href|import|url)\W{1,4}https?:/,f);
});
test("the conversation is one stream: cards, words and calls in time order",()=>{
  const at = s => new Date(Date.UTC(2026,0,1,0,0,s)).toISOString();
  const cards = [
    {id:"m1",type:"message",by:"owner",at:at(0),text:"fix it",to:null},
    {id:"d1",type:"dispatch",by:"owner",at:at(1),seat:"a"},
    {id:"m2",type:"message",by:"owner",at:at(20),text:"also this",to:"a",delivery:"sent"},
    {id:"k1",type:"candidate",by:"a",at:at(40),seat:"a"}];
  const tool = (id,s,name,title,status="ok") => ({id,kind:"tool",at:at(s),name,title,status});
  const act = {dispatch:"d1",seat:"a",state:"working",items:[
    {id:"p",kind:"text",by:"owner",at:at(2),text:'Task packet: "/x/packet.md". Read all of it.'},
    {id:"t1",kind:"text",by:"seat",at:at(3),text:"looking"},tool("c1",4,"Read","a.mjs"),tool("c2",5,"Read","a.mjs"),tool("c3",6,"Bash","node --test","error"),
    {id:"o",kind:"text",by:"owner",at:at(21),text:"also this "},{id:"t2",kind:"text",by:"seat",at:at(22),text:"yes"},
    tool("c4",30,"Edit","b.mjs"),tool("c5",31,"Bash","node --test","running")]};
  const rows = timeline(cards,[act]);
  assert.deepEqual(rows.map(r=>r.type),["owner","card","packet","head","text","tools","owner","head","text","tools","tools","card"]);
  assert.deepEqual(rows.filter(r=>r.type==="tools").map(r=>r.items.length),[3,1,1]);
  assert.deepEqual(rows.filter(r=>r.type==="head").map(r=>r.live),[false,true]);
  assert.equal(rows.filter(r=>r.type==="owner").length,2,"the same words are shown once");
  assert.deepEqual(toolCounts(rows.find(r=>r.type==="tools").items),[{kind:"read",n:1},{kind:"run",n:1}]);
  assert.deepEqual(timeline(cards,[]).map(r=>r.id),["m1","d1","m2","k1"]);
  const asked = {id:"q",type:"message",by:"owner",at:at(1),text:"yes?",to:"a",mode:"aside",delivery:"none"};
  assert.deepEqual(timeline([asked],[{dispatch:"d1",seat:"a",items:[{id:"o",kind:"text",by:"owner",at:at(2),text:"yes?"}]}]).map(r=>r.id),["q","o"],"a side question was not what the terminal got");
});
test("a repeated activity item replaces the earlier one in place",()=>{
  const now = mergeItems([{id:"1",status:"running"},{id:"2"}],[{id:"1",status:"ok"},{id:"3"}]);
  assert.deepEqual(now,[{id:"1",status:"ok"},{id:"2"},{id:"3"}]);
  assert.deepEqual([elapsed(27000),elapsed(200000),elapsed(4*3600e3+60e3)],["27s","3m 20s","4h 1m"]);
  assert.deepEqual([age("2026-01-01T00:00:00Z",Date.UTC(2026,0,1,0,5)),age(null,0),age("2026-01-01T00:00:00Z",0)],["5m",null,""]);
  assert.deepEqual([lasted(340),lasted(3),lasted(75000)],["0.3s","0.1s","1m 15s"]);
  // The side bar said "2m" in Chinese too.
  const min = lang => age("2026-01-01T00:00:00Z",Date.UTC(2026,0,1,0,2),lang).replace(/\s/g,"");
  assert.deepEqual([min("zh-Hant"),min("zh-Hans")],["2分鐘","2分钟"]);
  for (const lang of ["zh-Hant","zh-Hans"]) for (const ms of [27e3,200e3,4*3600e3+60e3,3*86400e3]) assert.doesNotMatch(elapsed(ms,lang),/[a-z]/i);
});
test("Markdown becomes plain data; markup and unsafe links stay text",()=>{
  assert.deepEqual(blocks("<img src=x onerror=1>"),[{t:"para",kids:[{t:"text",v:"<img src=x onerror=1>"}]}]);
  for (const u of ["javascript:alert(1)","data:text/html,x","file:///etc/hosts","//x.test/a","http://u:p@x.test/"]) assert.equal(safeLink(u),null,u);
  assert.deepEqual(inline("[a](javascript:x) ![pic](https://x.test/p.png)").map(n=>n.t),["text","text","link"]);
  assert.deepEqual(inline("a `b*c` **d** snake_case_name 2*3*4").map(n=>[n.t,n.v]).slice(0,4),[["text","a "],["code","b*c"],["text"," "],["strong",undefined]]);
  assert.equal(inline("snake_case_name").length,1);
  const list = blocks("1. one\n   - inner\n2. two\n\n```js\n**x**\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |");
  assert.deepEqual(list.map(b=>b.t),["list","pre","table"]);
  assert.equal(list[0].items.length,2);assert.equal(list[0].items[0].kids[1].t,"list");assert.equal(list[1].v,"**x**");
  assert.equal(gist("## Found **it**\n\nmore"),"Found it");
  const spent = worked();
  for (const s of ["*","_","`","[","![","> ","- ","~~","| ","#"]) blocks(s.repeat(8000));
  assert.ok(spent()<3000,"hostile text is read in bounded time: "+spent());
});

const paint = (lang,text) => { const open=[lang]; return text.split("\n").map(t=>markLine(open,t).map(([a,b,k])=>k+":"+t.slice(a,b))); };
test("colours are ranges over the line and never change a character",()=>{
  for (const f of [...scripts,"index.html","style.css","manifest.webmanifest"]) {
    const lines = source(f).split("\n").map((t,i)=>({k:"+",o:null,n:i+1,t})), mark = marker({path:f,hunks:[{lines}]});
    assert.ok(languageOf(f),f);
    let some = 0;
    lines.forEach(({t},i)=>{ let at = 0, back = ""; for (const [a,b,k] of mark(0,i)) { assert.ok(a>=at&&b>a&&b<=t.length&&/^[csknftp]$/.test(k),f+":"+(i+1)); back += t.slice(at,a)+t.slice(a,b); at = b; some++; } assert.equal(back+t.slice(at),t); });
    assert.ok(some,f);
  }
});
test("each language is told apart by name; anything else stays plain",()=>{
  assert.deepEqual(["a.ts","b.JSX","c.json","d.css","e.html","f.py","g.sh","h.md","i.rs","Makefile",null].map(languageOf),["js","js","json","css","html","python","shell","markdown",null,null,null]);
  assert.deepEqual(marker({path:"a.rs",hunks:[{lines:[{k:"+",t:"let x = 1"}]}]})(0,0),[]);
  assert.deepEqual(paint("js","const a = f(1) / 2 // x"),[["k:const","f:f","n:1","n:2","c:// x"]]);
  assert.deepEqual(paint("js","s.match(/[/'\"]/g)"),[["f:match","s:/[/'\"]/g"]]);
  assert.deepEqual(paint("js","`a${b({c: 1})}z\nend` + d"),[["s:`a","k:${","f:b","p:c","n:1","k:}","s:z"],["s:end`"]]);
  assert.deepEqual(paint("json",'{"a": "b", "c": [1, true]}'),[["p:\"a\"","s:\"b\"","p:\"c\"","n:1","k:true"]]);
  assert.deepEqual(paint("css","a:hover { color: #fff; }"),[["p:color","n:#fff"]]);
  assert.deepEqual(paint("html",'<a href="x">t</a>'),[["t:<a","p:href","s:\"x\"","t:>","t:</a>"]]);
  assert.deepEqual(paint("python",'"""a\nb""" + 1 # c'),[["s:\"\"\"a"],["s:b\"\"\"","n:1","c:# c"]]);
  assert.deepEqual(paint("shell",'if echo "$a"; then # b'),[["k:if","s:\"","p:$a","s:\"","k:then","c:# b"]]);
  assert.deepEqual(paint("markdown","# T\n```\n# x\n```\n`c`"),[["k:# T"],["s:```"],["s:# x"],["s:```"],["s:`c`"]]);
});
test("removed and added lines are read as two files, also when a hunk starts inside a comment",()=>{
  const line = (k,t)=>({k,t}), m = marker({path:"a.js",hunks:[{lines:[line("-","/* old"),line("+","let a"),line(" ","b()")]},{lines:[line(" "," * more"),line(" "," */"),line("+","let c")]}]});
  assert.deepEqual(m(0,1),[[0,3,"k"]]); assert.deepEqual(m(0,2),[[0,1,"f"]]);
  assert.deepEqual(m(1,0),[[0,7,"c"]]); assert.deepEqual(m(1,2),[[0,3,"k"]]);
});
test("a very long or hostile line costs little",()=>{
  assert.deepEqual(markLine(["js"],"1 ".repeat(5000)),[]);
  const spent = worked();
  for (const lang of ["js","css","html","python","shell","markdown","json"]) for (const s of ["/","[","`","<a ","'","${","/*",'"\\']) markLine([lang],s.repeat(Math.floor(2000/s.length)));
  assert.ok(spent()<2000);
});
test("a counterexample is placed on its page of lines, or known to have no place",()=>{
  const lines = Array.from({length:250},(_,i)=>({k:"+",o:null,n:i+1,t:"x"})), files = [{path:"a",hunks:[]},{path:"b",hunks:[{header:"@@",lines},{header:"@@",lines:[{k:"-",o:900,n:null,t:"y"},{k:" ",o:901,n:900,t:"z"}]}]}];
  for (const line of [1,99,100,101,199,200,250,900]) {
    const p = placeNote(files,{path:"b",line}); assert.equal(p.index,1);
    let cursor = [0,-1];
    for (const at of p.cursors) { assert.deepEqual(at,cursor); cursor = diffPage(files[1],at).next; }
    assert.ok(diffPage(files[1],p.cursors.at(-1)).rows.some(r=>r.n===line),"line "+line);
  }
  assert.deepEqual(placeNote(files,{path:"b",line:600}),{index:1,cursors:null});
  assert.deepEqual(placeNote(files,{path:"gone",line:1}),{index:null,cursors:null});
});
test("the conversation and the panel both keep a usable width",()=>{
  for (const room of [ROOM.chat+ROOM.side,860,1400]) for (const w of [0,380,560,9999]) { const s = sideWidth(w,room); assert.ok(s>=ROOM.side&&s<=ROOM.most&&room-s>=ROOM.chat); }
  assert.equal(sideWidth(560,1400),560);
});
test("every place that changed is listed over all files, and found on its page",()=>{
  const row = (k,o,n)=>({k,o,n,t:"x"}), files = [{path:"a",binary:true,hunks:[]},{path:"b",hunks:[{header:"@@",lines:[row(" ",1,1),row("-",2,null),row("+",null,2),row("+",null,3)]},{header:"@@",lines:Array.from({length:250},(_,i)=>row("+",null,i+20))}]},{path:"c",hunks:[{header:"@@",lines:[row("-",7,null),row("-",8,null)]}]}];
  const spots = spotsOf(files); assert.deepEqual(spots.map(s=>[s.f,s.h,s.from,s.to,s.adds,s.dels]),[[1,0,1,3,2,1],[1,1,20,269,250,0],[2,0,7,8,0,2]]);
  for (const s of spots) assert.ok(diffPage(files[s.f],placeSpot(files,s).at(-1)).rows.some(r=>r.header));
  assert.deepEqual(placeNote(files,{path:"b",line:200}).h,1);
});
test("code colours read well on plain, added and removed lines, in light and dark",()=>{
  const css = source("style.css"), pair = v => new RegExp("--"+v+": light-dark\\((#\\w+), (#\\w+)\\)").exec(css).slice(1);
  const lum = h => { const x = h.length===4 ? [...h.slice(1)].map(c=>c+c) : h.slice(1).match(/../g); const [r,g,b] = x.map(v=>{v=parseInt(v,16)/255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;}); return .2126*r+.7152*g+.0722*b; };
  for (const c of ["hc","hs","hk","hn","hf","ht","hp"]) for (const b of ["canvas","add","del"]) for (const i of [0,1]) {
    const x = lum(pair(c)[i]), y = lum(pair(b)[i]), k = (Math.max(x,y)+.05)/(Math.min(x,y)+.05); assert.ok(k>=4.5,`${c} on ${b}: ${k.toFixed(2)}`);
  }
});
