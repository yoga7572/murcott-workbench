import test from "node:test";
import assert from "node:assert/strict";
import {language, cardView, can, counterReview, newCounters, diffPage, links, gate, coalescer} from "../web/model.mjs";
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
test("receipt and acceptance remain different; server prose remains literal",()=>{
  const tr=k=>en[k]??en.unknown;
  const c=cardView({type:"candidate",receipt:{work:"DONE",text:"<em>ok</em>"},verdict:null,adds:0,dirty:false},tr,"en");
  assert.deepEqual(c.info.find(([k])=>k===en.receipt),[en.receipt,en.DONE]);
  assert.deepEqual(c.info.find(([k])=>k===en.verdict),[en.verdict,en.unknown]);
  assert.deepEqual(c.info.find(([k])=>k===en.report),[en.report,"<em>ok</em>"]);
  assert.deepEqual(c.info.find(([k])=>k===en.adds),[en.adds,"0"]);
  assert.deepEqual(c.info.find(([k])=>k===en.dirty),[en.dirty,en.no]);
  assert.equal(cardView({type:"later",text:"<script>x</script>"},tr,"en").body,"<script>x</script>");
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
