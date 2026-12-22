import en from "./en.mjs";
import hans from "./zh-Hans.mjs";
import hant from "./zh-Hant.mjs";
import {locales, language, list, can, fact, cardView, counterReview, newCounters, shortSHA, verdictAction, diffAnchor, chatShortcut, links, gate, coalescer} from "./model.mjs";
import {el, join, button, children} from "./dom.mjs";

const $ = id => document.getElementById(id);
const dict = {en, "zh-Hans":hans, "zh-Hant":hant};
let saved;
try { saved = localStorage.getItem("murcott.language"); } catch {}
let locale = [...locales,"system"].includes(saved) ? saved : "en";
let lang = language(locale, navigator.languages || [navigator.language]);
const tr = key => Object.hasOwn(dict[lang], key) ? dict[lang][key] : dict[lang].unknown;
const f = x => fact(x,tr);
const num = n => typeof n === "number" ? new Intl.NumberFormat(lang).format(n) : tr("unknown");
const date = at => Number.isFinite(new Date(at ?? NaN).getTime()) ? new Intl.DateTimeFormat(lang,{dateStyle:"short",timeStyle:"medium"}).format(new Date(at)) : tr("unknown");
const a = encodeURIComponent;
function segment(id) { if (typeof id !== "string" || !id || id === "." || id === "..") throw Error("invalid id"); return a(id); }
const taskURL = id => "/ui/tasks/"+segment(id);
const key = (...parts) => JSON.stringify(parts);
const mobile = matchMedia("(max-width:700px)");
let view = mobile.matches ? "decide" : "talk", task = "", cand = "", dispatch = "", path = "", query = "", queue = "decide";
let state, detail, diff, terminal, results, docs;
let retryTimer = null, retryDelay = 1000;
let epoch = 0, auth = true, error = "", stream, connected = false, last = null, rev = null, loading = true;
let fileOffset = 0, fileIndex = 0, cursors = [[0,-1]], selectedRef = null, candidateRef = null, edit = null, fresh = new Map();
const drafts = new Map(), pendingUI = new Map();
const inline = new Map(), seatsPicked = new Map();
let shownChat = null, lineEdit = null, chatComposing = false, chatIMEGuard = false;
const writes = gate(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,"0")).join(""));
const listCards = () => list(detail?.cards);
const candidate = () => listCards().find(c => c.type === "candidate" && c.cand === cand);
const readActions = op => op === "create" ? can(state,"create") :
  can(detail?.task,op) || can(detail,op) || (op === "say" && can(detail?.composer,op));
const B = (k, text, cb, selected, cls) => button(k,text,cb,selected,cls);
const block = (tag, cls, ...nodes) => join(el(tag,null,cls),...nodes);
const hint = (s, k) => el("p",s,"muted",k);
const heading = (level, s) => el("h"+level,s);
const bar = (...items) => block("div","bar",...items);
const empty = () => hint(tr("empty"));
const isTaskView = () => ["talk","evidence","seats"].includes(view);
const seat = id => list(state?.seats).find(s=>s.id===id);
const seatName = id => seat(id)?.name || "";
const currentDispatch = () => listCards().find(c=>c.type==="dispatch" && c.id===dispatch);
const present = s => s != null && s !== "";
const strings = (...s) => s.filter(present).join(" · ");
const withText = (label, value) => present(value) ? hint(tr(label)+": "+value) : null;

async function api(url, body) {
  const res = await fetch(url,{method:body === undefined ? "GET" : "POST", credentials:"same-origin",
    cache:"no-store", redirect:"error", ...(body === undefined ? {} : {headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})});
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error("HTTP "+res.status),{status:res.status,code:data.code,definite:res.status>=400 && res.status<500 && res.status!==408});
  }
  if (body !== undefined) return; // Writes have no specified success body.
  const data = await res.json();
  if (!data || data.protocol !== 1) throw new Error("protocol");
  return data;
}
let worker = null, job = 0, sliceSeq = 0;
const jobs = new Map();
function diffRead(url,load,reset=false) {
  if (!worker) {
    worker = new Worker(new URL("./diff-worker.mjs",import.meta.url),{type:"module"});
    worker.onmessage = ({data:r}) => {
      const p = jobs.get(r.id); if (!p) return; jobs.delete(r.id);
      if(r.error)p.reject(Object.assign(Error("diff"),{status:r.status}));else p.resolve(r.value);
    };
    worker.onerror = () => {
      for(const p of jobs.values())p.reject(Error("diff")); jobs.clear();worker.terminate();worker=null;
    };
  }
  return new Promise((resolve,reject)=>{
    const id=++job;jobs.set(id,{resolve,reject});
    worker.postMessage({id,url,load,index:reset?0:fileIndex,offset:reset?0:fileOffset,cursor:reset?[0,-1]:cursors.at(-1)});
  });
}
function sliceDiff(){
  if(view!=="evidence" || !cand)return;
  const token=++sliceSeq,e=epoch;
  diffRead(taskURL(task)+"/diff?cand="+a(cand),false).then(d=>{
    if(e===epoch && token===sliceSeq && d.cand===cand){diff=d;paint();}
  },()=>{if(e===epoch && token===sliceSeq)invalidate();});
}
function dropStream() { stream?.close(); stream = null; connected = false; rev = null; }
function events() {
  if (stream || !auth || !navigator.onLine) return;
  const s = new EventSource("/ui/events"); stream = s;
  s.onopen = () => { if (stream !== s) return; rev = null; connected = true; paintStatus(); refresh(); };
  s.onerror = () => { if (stream === s) { connected = false; paintStatus(); refresh(); } };
  s.onmessage = ev => {
    if (stream !== s) return;
    try { const v = JSON.parse(ev.data).rev; if (!Number.isSafeInteger(v) || v !== rev) { rev = v; refresh(); } }
    catch { refresh(); }
  };
}
function invalidate() { epoch++; loading = true; error = ""; paint(); refresh(); }
function go(v, opts = {}) {
  const changedTask = opts.task !== undefined && opts.task !== task;
  if (changedTask) { task = opts.task; detail = null; cand = ""; dispatch = ""; terminal = null; diff = null; }
  if(v!==view || changedTask || opts.cand!==undefined) lineEdit=null;
  if (opts.cand !== undefined && cand !== opts.cand) { cand = opts.cand; diff = null; cursors = [[0,-1]]; fileIndex = fileOffset = 0; }
  if (opts.dispatch !== undefined && dispatch !== opts.dispatch) { dispatch = opts.dispatch; terminal = null; }
  if (opts.queue) queue = opts.queue;
  if (opts.path !== undefined && path !== opts.path) { path = opts.path; docs = null; }
  if (opts.q !== undefined && query !== opts.q) { query = opts.q; results = null; }
  candidateRef = opts.candidateRef ?? null; selectedRef = opts.ref ?? null; view = v; $("main").scrollTop = 0; invalidate();
}
function stopRetry() { clearTimeout(retryTimer); retryTimer = null; }
function retryRead() {
  if (retryTimer || !auth || !navigator.onLine) return;
  retryTimer = setTimeout(() => { retryTimer = null; refresh(); },retryDelay);
  retryDelay = Math.min(30000, retryDelay * 2);
}
function requireLogin(message) {
  stopRetry();
  auth = false; dropStream();
  if (edit?.op !== "login") {
    if (edit) { saveDraft(); dismiss(true); }
    state = detail = diff = terminal = results = docs = null;
    error = "session"; paint(); openForm("login");
  }
  if (edit) showIssue(message);
}
const refresh = coalescer(async () => {
  if (!auth || !navigator.onLine) { loading = false; paint(); return; }
  const e = epoch;
  try {
    const s = await api("/ui/state");
    if (e !== epoch) return;
    const t = list(s.tasks).some(t => t.id === task) ? task : list(s.tasks)[0]?.id || "";
    const d = t && isTaskView() ? await api(taskURL(t)) : null;
    if (e !== epoch) return;
    const cards = list(d?.cards), cs = cards.filter(c => c.type === "candidate"), ds = cards.filter(c => c.type === "dispatch");
    const c = candidateRef ? cs.find(c => c.id === candidateRef) : cs.find(c => c.cand === cand) || cs.at(-1), dp = ds.find(x => x.id === dispatch) || ds.at(-1);
    const sliceAt = sliceSeq;
    const [df,tm,rs,dc] = await Promise.all([
      view === "evidence" && c ? diffRead(taskURL(t)+"/diff?cand="+a(c.cand),true,c.cand!==cand) : null,
      ["talk","seats"].includes(view) && dp ? api(taskURL(t)+"/terminal?dispatch="+a(dp.id)).catch(err => {if(err.status===401)throw err;return null;}) : null,
      view === "search" && query ? api("/ui/search?q="+a(query)+"&scope=project") : null,
      view === "docs" ? api("/ui/docs"+(path ? "?path="+a(path) : "")) : null]);
    if (e !== epoch) return;
    if (d && d.task?.id !== t || df && df.cand !== c?.cand || tm && tm.dispatch !== dp?.id) throw new Error("identity");
    if (cand !== (c?.cand || "")) { fileIndex = fileOffset = 0; cursors = [[0,-1]]; }
    if (!savingLocale && !writes.pending("settings") && locale!==(s.locale ?? "en")) useLocale(s.locale ?? "en");
    state = s; task = t; detail = d; cand = c?.cand || ""; dispatch = dp?.id || "";
    if(sliceSeq===sliceAt || !df)diff = df; else sliceDiff(); terminal = tm; results = rs; docs = dc; error = ""; last = Date.now(); stopRetry(); retryDelay = 1000; events();
  } catch (err) { if (e !== epoch) return; if (err.status === 401) requireLogin("session"); else { error = "readError"; retryRead(); } }
  finally { if (e === epoch) { loading = false; paint(); refreshReview(); locate(); } }
});
function locate() {
  if (!selectedRef) return;
  const n = [...$("page").querySelectorAll("[data-ref]")].find(n => n.dataset.ref === selectedRef);
  if (n) { n.scrollIntoView({block:"center"}); n.focus({preventScroll:true}); selectedRef = null; }
}
function paintStatus() {
  const l = links(navigator.onLine,connected,last);
  $("connection").textContent = auth ? tr(l.status)+(l.status==="offline" ? " · "+tr("last")+": "+date(l.last) : "") : tr("login");
}
function nav(k,label,v,opts,on) { return B(k,label,() => go(v,opts),on ?? (view === v)); }
function queueButtons(){
  return ["decide","anomalies","review"].map(q => {
    const items=state?.queues?.[q];
    return join(B("queue-"+q,"",()=>go("decide",{queue:q}),view==="decide"&&queue===q,"count"),
      el("span",tr(q==="review"?"reviewQueue":q)),Array.isArray(items)?el("strong",num(items.length)):null);
  });
}
function taskButtons() {
  return list(state?.tasks).map(t => nav("task-"+t.id,strings(t.title,tr(t.stage)),"talk",{task:t.id},view==="talk" && task===t.id));
}
function seatList() {
  return list(state?.seats).map(s => {
    const badge=el("span",Array.from(s.name || "")[0] || "", "avatar");badge.setAttribute("aria-hidden","true");
    return join(el("div",null,"seat",s.id),badge,el("span",s.name),el("span",tr(s.state),"muted"));
  });
}
function rail() {
  const logo = el("img"); logo.src = "./icon.svg"; logo.alt = "";
  return [block("div","brand",logo,el("strong","Murcott")),
    block("section","",queueButtons()),block("section","",state?.project?.name?heading(2,state.project.name):null,taskButtons(),readActions("create")?action("create"):null),
    block("section","",nav("search",tr("search"),"search"),nav("docs",tr("docs"),"docs")),
    block("section","",nav("seats",tr("seats"),"seats"),seatList()),hint(tr("backend")+": "+f(state?.terminal?.backend))];
}
function paint() {
  document.documentElement.lang = lang;
  $("brand").textContent=view==="talk" && detail?.task?.title ? detail.task.title : tr(view==="evidence"?"evidence":view);
  $("language").lastElementChild.textContent = tr("system"); $("localeLabel").textContent=tr("language"); $("settings").hidden=!auth || view!=="seats";
  $("skip").textContent = tr("skip"); $("language").setAttribute("aria-label",tr("language"));
  $("rail").setAttribute("aria-label",tr("navigate")); $("mobile").setAttribute("aria-label",tr("navigate"));
  paintStatus();
  const scroller = $("main"), before = scroller.scrollTop;
  const active = document.activeElement, activeKey = active?.dataset.key;
  children($("rail"),rail());
  children($("tabs"),["talk","evidence","search","docs"].map(v => nav(v,tr(v),v)));
  children($("mobile"),["decide","talk","tasks","seats"].map(v => nav(v,tr(v),v,v==="decide"?{queue:"decide"}:{},view===v || v==="decide"&&view==="evidence" || v==="tasks"&&["docs","search"].includes(view))));
  const alert = error ? [hint(tr(error)),B("reload",tr(auth?"retryRead":"login"),() => auth?invalidate():openForm("login"))] : loading?[hint(tr("loading"))]:[];
  children($("notice"),alert);
  children($("page"),!auth ? [] : [page()]);
  if (activeKey && !active.isConnected && document.activeElement === document.body) {
    [...document.querySelectorAll("[data-key]")].find(n => n.dataset.key===activeKey)?.focus({preventScroll:true});
  }
  renderChat(); renderJudgeDock(); mountLineEdit(); renderLocale();
  scroller.scrollTop = before;
}
function action(op, c, extra = {}) {
  const j = ["PASS","FAIL"].includes(op) ? verdictAction(counterReview(listCards(),c).seen.length>0,op) : null;
  const label = j?.label || (op === "counter" ? "notes" : op);
  const first = j?.primary || op==="open" && !can(c,"send") || op==="send";
  return B(key(op,c?.id,extra),tr(label),() => openForm(op,c,extra),false,first ? "go":"");
}
function codeDetails(label,value) {
  if (!present(value)) return null;
  const copy = B("copy-"+label,tr("copy"),async ev=>{
    const b=ev.currentTarget, field=b.previousElementSibling;
    try { await navigator.clipboard.writeText(value); b.textContent=tr("copied"); }
    catch { const r=document.createRange();r.selectNodeContents(field);const sel=getSelection();
      if(sel){sel.removeAllRanges();sel.addRange(r);}b.textContent=tr("copyManual"); }
  });
  return block("div","copy-row",el("span",tr(label)),el("code",value,"mono"),copy);
}
function candidateCodes(c) {
  return block("details","candidate-details",el("summary",tr("detail")),codeDetails("sha",c.cand),codeDetails("base",c.base));
}
function candidateHeadline(c,m) {
  const cs=[
    c.files!=null ? num(c.files)+" "+tr("filesCount") : "",
    c.adds!=null ? "+"+num(c.adds) : "",
    c.dels!=null ? "−"+num(c.dels) : "",
    Array.isArray(c.counters) ? num(c.counters.length)+" "+tr("counterCount") : "",
    m.state
  ];
  return join(el("div",null,"card-line"),el("strong",strings(tr("candidate"),shortSHA(c.cand))),el("span",strings(...cs),"muted"));
}
function card(c) {
  const n = el("article",null,c.type === "message" ? "bubble"+(c.by==="owner"?" mine":"") : "card"+(c.type==="candidate"?" candidate":""),c.id);
  n.dataset.ref=c.id;n.tabIndex=-1;
  const m=cardView(c,tr,lang,seatName);
  if(c.type==="message"){
    const meta=strings(m.by,m.at,m.state);
    return join(n,meta?hint(meta):null,el("div",m.body,"body"));
  }
  if(c.type==="dispatch"){
    return join(n,block("div","card-line",el("strong",strings(c.role?tr(c.role):"",seatName(c.seat)) || tr("dispatch")),el("span",m.state,"muted")),
      m.body ? el("p",m.body,"inline-error") : null);
  }
  const dl = el("dl");
  for(const [k,v] of m.info)join(dl,el("dt",k),el("dd",v));
  if(c.type==="candidate"){
    const details=candidateCodes(c);
    join(details,m.body?el("p",m.body,"body"):null,m.info.length?dl:null,c.unsigned===true?hint(tr("unsigned")):null);
    return join(n,candidateHeadline(c,m),nav("changes",tr("diff"),"evidence",{cand:c.cand},false),details);
  }
  const meta=strings(m.by,m.at);
  return join(n,m.title!==tr("unknown")?el("strong",m.title):null,meta?hint(meta):null,m.body?el("p",m.body,"body"):null,m.info.length?dl:null,c.unsigned===true?hint(tr("unsigned")):null);
}
function terminalPanel() {
  const all=listCards().filter(c=>c.type==="dispatch"), d=currentDispatch();
  const stateLabel=tr(terminal?.state ?? "unknown");
  return block("section","execution stack",heading(2,strings(seatName(d?.seat),tr("terminal"))),
    all.length>1 ? bar(all.map(c=>nav("term-"+c.id,strings(c.role?tr(c.role):"",seatName(c.seat),c.gen!=null?num(c.gen):"")||tr("dispatch"),view,{dispatch:c.id},c.id===dispatch))) : null,
    d ? bar(["open","send"].filter(op=>can(d,op)).map(op=>action(op,d))) : null,
    d && (can(d,"send")||can(d,"open")) ? hint(tr(can(d,"send")?"nextSend":"nextOpen")) : null,
    block("div","console",hint(strings(stateLabel,terminal?.at?date(terminal.at):"")),
      terminal?.truncated?hint(tr("truncated")):null,
      terminal?.lines?.length ? el("pre",list(terminal.lines).join("\n"),"mono","output") : hint(tr("pendingOutput"))));
}
function firstDispatchPanel() {
  const p=block("section","execution stack",heading(2,tr("dispatch")));
  if (!readActions("dispatch")) return p;
  const t=task, choices=list(state?.seats).filter(s=>present(s.name)), k=key("initial-dispatch",t);
  const work=inline.get(k), sel=seatsPicked.get(t), chosen=choices.find(x=>x.id===sel);
  const select=bar(choices.map(s=>{
    const item=B("pick-"+s.id,s.name,()=>{seatsPicked.set(t,s.id);paint();});
    item.setAttribute("aria-pressed",String(s.id===sel)); item.disabled=!!work?.busy||!!work?.retry; return item;
  }));
  const send=B("first-dispatch",tr(work?.busy?"busy":work?.retry?"retry":"dispatch"),()=>{
    if(!canInline(t,"dispatch") || currentDispatch() && !work?.retry || !chosen && !work?.retry) return;
    inlineWrite(k,taskURL(t)+"/dispatch",{seat:sel,role:"dev"});
  },false,"go");
  send.disabled=!!work?.busy || (!chosen&&!work?.retry) || !canInline(t,"dispatch");
  return join(p,heading(3,tr("chooseSeat")),choices.length?select:empty(),
    detail.task.acceptance?block("div","",heading(3,tr("acceptance")),el("p",detail.task.acceptance,"body")):null,
    block("div","",heading(3,tr("packetPreview")),hint(tr("packetParts"))),send,inlineIssue(work));
}
function tasksPage() {
  return block("section","pane stack",heading(1,tr("tasks")),bar(readActions("create")?action("create"):null,nav("search",tr("search"),"search"),nav("docs",tr("docs"),"docs")),
    taskButtons().length?taskButtons():empty());
}
function talkPage() {
  if (!detail) return block("section","pane",heading(1,tr("talk")),loading?hint(tr("loading")):hint(tr("choose")),readActions("create")?action("create"):null);
  const cards=listCards(), d=currentDispatch(), recovering=inline.get(key("initial-dispatch",task))?.retry;
  return block("div","grid discussion",
    block("section","pane stack",heading(1,detail.task.title),cards.length?cards.map(card):empty()),
    block("aside","pane",!d || recovering ? firstDispatchPanel() : terminalPanel(),
      d&&!recovering&&readActions("dispatch") ? action("dispatch") : null));
}
function queuePage() {
  const qs = list(state?.queues?.[queue]);
  return block("section","pane stack",heading(1,tr(queue==="review"?"reviewQueue":queue)),bar(queueButtons()),
    qs.length ? qs.map((x,i) => {
      const t = list(state?.tasks).find(t=>t.id===x.task);
      return block("article","card",heading(2,t?.title || tr("detail")),hint(tr(x.kind)),x.text!=null?el("p",x.text,"body"):null,
        B("visit"+i,tr("detail"),()=>{if(x.kind==="candidate")go("evidence",{task:x.task,candidateRef:x.ref});else go("talk",{task:x.task,ref:x.ref});}));
    }) : empty());
}
function counterRow(r,added) {
  return join(el("article",null,"card"+(added?" new":""),r.id),el("strong",tr(added?"new":"counter")),
    hint(strings(tr(r.open===true?"unresolved":r.open===false?"resolved":"unknown"),r.path ? r.path+(r.line!=null?":"+num(r.line):""):"")),el("p",r.text,"body"));
}
function diffPanel(c) {
  const p = block("section","pane stack",heading(1,tr("diff")+" "+shortSHA(c.cand)),c.base?hint(tr("base")+": "+shortSHA(c.base)):null,candidateCodes(c));
  if (!diff) return join(p,loading?hint(tr("loading")):empty());
  const count=diff.count;
  if (diff.truncated) p.append(hint(tr("truncated")));
  if (!count) return join(p,empty());
  const offset=diff.offset;
  const navFiles = bar(diff.names.map((name,i)=>B("file"+(offset+i),f(name),()=>{
    fileIndex=offset+i; cursors=[[0,-1]]; sliceDiff();
  },diff.index===offset+i)));
  if(offset) navFiles.prepend(B("files-prev",tr("previous"),()=>{fileOffset=offset-24;sliceDiff();}));
  if(offset+24<count) navFiles.append(B("files-next",tr("next"),()=>{fileOffset=offset+24;sliceDiff();}));
  const file=diff.file;
  join(p,navFiles,heading(2,file.path),hint(strings(file.status?tr(file.status):"",file.adds!=null?"+"+num(file.adds):"",file.dels!=null?"−"+num(file.dels):"")));
  if(file.binary) return join(p,hint(tr("binary")));
  if(file.truncated) p.append(hint(tr("truncated")));
  const page=diff.page, table = el("table"), body = el("tbody");
  const head = el("tr");
  for(const label of ["oldLine","newLine","diff","text"]) {const th=join(el("th"),el("span",tr(label),"sr-only"));th.scope="col";head.append(th);}
  table.append(join(el("thead"),head),body);
  for(const r of page.rows) {
    const row=el("tr",null,r.header!==undefined?"hunk":r.k==="+"?"add":r.k==="-"?"del":"");
    if(r.header!==undefined) {const cell=el("td",r.header);cell.colSpan=4;row.append(cell);body.append(row);continue;}
    const anchor=diffAnchor(file.path,r), k=anchor && lineKey(task,c.cand,anchor), active=lineEdit?.key===k;
    const selectable=anchor&&can(c,"counter");
    const activate=()=>{ if(!selectable)return; lineEdit={...anchor,key:k,task,cand:c.cand,card:c.id};paint();$("lineText")?.focus({preventScroll:true}); };
    const comment=selectable?B("comment-"+k,r.t || "\u00a0",activate,false,"diff-comment"):null;
    if(comment)comment.setAttribute("aria-label",tr("commentLine")+" "+num(r.n)+": "+r.t);
    join(row,el("td",r.o==null?"":num(r.o)),el("td",r.n==null?"":num(r.n)),el("td",r.k),join(el("td"),comment || el("span",r.t)));
    if(selectable){row.classList.add("selectable");row.onclick=ev=>{if(!ev.target.closest("button"))activate();};}
    body.append(row);
    if(active && selectable){
      const host=el("td",null,"line-host","host-"+k);host.id="lineHost";host.dataset.island="";host.colSpan=4;
      body.append(join(el("tr",null,"line-entry","entry-"+k),host));
    }
  }
  const sc=block("div","diff",table);sc.tabIndex=0;sc.setAttribute("aria-label",tr("diff"));
  return join(p,sc,bar(cursors.length>1?B("prev",tr("previous"),()=>{cursors.pop();sliceDiff();}):null,
    page.next?B("next",tr("next"),()=>{cursors.push(page.next);sliceDiff();}):null));
}
function evidencePage() {
  const c=candidate();
  if (!c) return block("section","pane stack",heading(1,tr("evidence")),loading?hint(tr("loading")):empty());
  const rv=counterReview(listCards(),c), ids=fresh.get(key(task,c.cand)) || [];
  const all=listCards().filter(x=>x.type==="candidate");
  const panel=block("aside","pane stack review-panel",
    all.length>1?bar(all.map(x=>nav(x.id,shortSHA(x.cand),"evidence",{cand:x.cand},x.id===c.id))):null,
    heading(2,tr("counter")),rv.rows.length?rv.rows.map(r=>counterRow(r,ids.includes(r.id))):hint(tr(rv.complete?"noCounter":"incomplete")),
    can(c,"counter")?action("counter",c,{path:diff?.file?.path || ""}):null,
    detail?.task?.acceptance?block("div","",heading(2,tr("acceptance")),el("p",detail.task.acceptance,"body")):null,
    c.receipt?.text?block("div","",heading(2,tr("receipt")),el("p",c.receipt.text,"body")):null);
  if(rv.complete)panel.append(block("div","desktop-verdict",judgeButtons(c,rv)));
  else panel.append(hint(tr("incomplete")));
  if(c.unsigned===true)panel.append(hint(tr("unsigned")));
  return block("div","grid evidence",panel,diffPanel(c));
}
function judgeButtons(c,rv) {
  const order=rv.seen.length ? ["FAIL","PASS"] : ["PASS","FAIL"];
  return bar(order.filter(op=>can(c,op)).map(op=>action(op,c)));
}
function renderJudgeDock() {
  const c=view==="evidence" && candidate(), rv=c&&counterReview(listCards(),c);
  const visible=auth && rv?.complete && ["PASS","FAIL"].some(op=>can(c,op));
  $("judgeDock").hidden=!visible;
  children($("judgeDock"),visible?[judgeButtons(c,rv)]:[]);
}
function searchPage() {
  const p=block("section","pane stack",heading(1,tr("search")),bar(B("searchQuery",query||tr("searchQuery"),()=>openForm("search")),nav("tasks",tr("tasks"),"tasks")));
  if(!results) return join(p,loading?hint(tr("loading")):empty());
  join(p,hint(tr("shown")+": "+num(results.shown)+" · "+tr("total")+": "+num(results.total)),results.truncated?hint(tr("truncated")):null);
  const hits=list(results.hits);
  if(!hits.length)p.append(empty());
  hits.forEach((h,i)=>p.append(block("article","card",hint(strings(tr(h.source),h.at?date(h.at):"")),el("p",f(h.text),"body"),
    h.task?nav("hit"+i,tr("detail"),"talk",{task:h.task,ref:h.ref},false):null)));
  return p;
}
function page() {
  switch(view) {
    case "tasks": return tasksPage();
    case "talk": return talkPage();
    case "decide": return queuePage();
    case "evidence": return evidencePage();
    case "search": return searchPage();
    case "docs": return block("section","pane stack",heading(1,tr("docs")),bar(nav("tasks",tr("tasks"),"tasks")),
      bar(list(docs?.files).map(p=>nav(p,p,"docs",{path:p},p===docs.path))),docs?.path?heading(2,docs.path):null,docs?.text!=null?el("pre",docs.text):empty());
    case "seats": return block("section","pane stack",heading(1,tr("seats")),seatList().length?seatList():empty(),currentDispatch()?terminalPanel():null);
  }
}
function canInline(t,op) {
  return auth && navigator.onLine && !error && t===task && detail?.task?.id===t && readActions(op);
}
function inlineIssue(w) {
  if(!w?.issue)return null;
  const n=el("p",tr(w.issue),"inline-error");n.setAttribute("role","alert");return n;
}
async function inlineWrite(k,url,body,{clear,done}={}) {
  const w=inline.get(k)||{};
  if(w.busy)return;
  inline.set(k,w); w.busy=true; w.issue=""; paint();
  try{
    const retry=w.retry;
    await writes.write(k,retry?.url??url,retry?.body??body,api);
    inline.delete(k);clear?.();done?.();invalidate();
  }catch(err){
    if(!err.definite){w.retry ||= {url,body};w.issue="retrySame";}
    else if(err.status===401){w.retry=null;w.issue="session";requireLogin("session");}
    else {w.retry=null;w.issue=err.status===413?"long":"writeError";}
  }finally{w.busy=false;paint();}
}
const chatKey = t=>key("chat",t);
const chatDraft = t=>drafts.get(chatKey(t)) || {text:"",to:"",mode:""};
const fieldChoice = (select, options, value) => {
  const list=options.slice();
  if(!list.some(([v])=>v===value))list.unshift([value,tr("chooseAgain"),true]);
  let opts=select.options;
  const replace=list.length!==opts.length || list.some(([v],i)=>opts[i].value!==v);
  if(replace)select.replaceChildren(...list.map(([v,l,d])=>{
    const option=el("option",l);option.value=v;option.disabled=!!d;return option;
  }));
  else list.forEach(([,l,d],i)=>{if(opts[i].textContent!==l)opts[i].textContent=l;opts[i].disabled=!!d;});
  if(select.value!==value)select.value=value;
};
function renderChat() {
  const shown=auth&&view==="talk"&&detail?.task?.id===task&&readActions("say");
  $("composerDock").hidden=!shown;
  if(!shown)return;
  const d=chatDraft(task), w=inline.get(chatKey(task)), tx=$("chatText");
  const modes=list(detail.composer?.modes), to=list(detail.composer?.to).filter(id=>seatName(id));
  const value=d.mode || (modes.includes("main")?"main":modes[0]||"");
  if(shownChat!==task){shownChat=task;tx.value=d.text;}
  tx.placeholder=tr("chatPlaceholder");$("chatLabel").textContent=tr("text");
  $("chatToLabel").textContent=tr("to");$("chatModeLabel").textContent=tr("mode");
  fieldChoice($("chatTo"),[["",tr("nobody")],...to.map(id=>[id,seatName(id)])],d.to);
  fieldChoice($("chatMode"),modes.map(id=>[id,tr(id)]),value);
  tx.readOnly=!!w?.busy || !!w?.retry;
  $("chatTo").disabled=$("chatMode").disabled=tx.readOnly;
  $("chatSend").textContent=tr(w?.busy?"busy":w?.retry?"retry":"say");
  $("chatSend").disabled=!canInline(task,"say")||!!w?.busy;
  $("chatIssue").textContent=w?.issue?tr(w.issue):"";
}
function syncChat() {
  if(!shownChat)return;
  drafts.set(chatKey(shownChat),{text:$("chatText").value,to:$("chatTo").value,mode:$("chatMode").value});
}
$("chatText").addEventListener("input",syncChat);
$("chatTo").onchange=$("chatMode").onchange=syncChat;
$("chatText").addEventListener("compositionstart",()=>{chatComposing=true;});
$("chatText").addEventListener("compositionend",()=>{chatComposing=false;chatIMEGuard=true;setTimeout(()=>{chatIMEGuard=false;},0);syncChat();});
$("chatText").addEventListener("keydown",e=>{
  if(chatShortcut(e,chatComposing || chatIMEGuard)){e.preventDefault();$("composer").requestSubmit($("chatSend"));}
});
$("composer").onsubmit=ev=>{
  ev.preventDefault(); if(chatComposing || chatIMEGuard || view!=="talk" || !canInline(task,"say"))return;
  syncChat();
  const t=task,k=chatKey(t),d=chatDraft(t),w=inline.get(k)||{};
  if(!w.retry){
    w.issue=!d.text.trim()?"needFields":
      !list(detail.composer?.modes).includes(d.mode) || (d.to && !list(detail.composer?.to).includes(d.to)) ? "chooseAgain" : "";
    if(w.issue){inline.set(k,w);renderChat();return;}
  }
  inlineWrite(k,taskURL(t)+"/say",{text:d.text,to:d.to||null,mode:d.mode},{
    clear:()=>{
      drafts.set(k,{...d,text:""});
      if(shownChat===t)$("chatText").value="";
    }});
};
const lineKey = (t,cand,anchor)=>key("line",t,cand,anchor.path,anchor.line);
function allowLine(e) {
  return auth && navigator.onLine && !error && view==="evidence" && task===e.task &&
    candidate()?.id===e.card && can(candidate(),"counter");
}
function mountLineEdit() {
  const host=$("lineHost"), e=lineEdit;
  if(!host || !e)return;
  let field=host.querySelector("textarea"), submit, issue;
  const w=inline.get(e.key), blocked=!!w?.busy || !!w?.retry;
  if(!field){
    field=el("textarea"); field.id="lineText"; field.rows=2; field.value=drafts.get(e.key)||"";
    field.addEventListener("input",()=>{drafts.set(e.key,field.value);});
    issue=el("p",null,"inline-error");issue.id="lineIssue";issue.setAttribute("role","alert");
    submit=el("button",null,"go");submit.id="lineSubmit";submit.type="submit";
    const form=block("form","line-form",join(el("label"),el("span",tr("commentLine")+" "+num(e.line)),field),issue,bar(
      B("line-close",tr("close"),()=>{lineEdit=null;paint();}),submit));
    form.onsubmit=ev=>{
      ev.preventDefault();if(!allowLine(e))return;
      const w=inline.get(e.key)||{};
      if(!w.retry && !field.value.trim()){w.issue="needFields";inline.set(e.key,w);mountLineEdit();return;}
      inlineWrite(e.key,taskURL(e.task)+"/counter",{cand:e.cand,text:field.value,path:e.path,line:e.line},{
        clear:()=>{drafts.delete(e.key);if(lineEdit?.key===e.key)lineEdit=null;}
      });
    };
    host.append(form);
  }
  submit=$("lineSubmit");issue=$("lineIssue");
  field.readOnly=blocked;submit.disabled=!!w?.busy || !allowLine(e);submit.textContent=tr(w?.busy?"busy":w?.retry?"retry":"notes");
  issue.textContent=w?.issue?tr(w.issue):"";
}
function routeFor(e) {
  if(e.op==="create")return "/ui/tasks";
  if(e.op==="open"||e.op==="send")return "/ui/dispatch/"+segment(e.card)+"/"+e.op;
  return taskURL(e.task)+"/"+(["PASS","FAIL"].includes(e.op)?"judge":e.op);
}
const isJudge = e => e && ["PASS","FAIL"].includes(e.op);
function allowed(e) {
  if (!auth || error || !navigator.onLine) return false;
  if(e.op==="create")return readActions("create");
  if(e.task!==task || detail?.task?.id!==task)return false;
  if(e.op==="say"||e.op==="dispatch")return readActions(e.op);
  const c=listCards().find(x=>x.id===e.card);
  return c && can(c,e.op) && (!e.cand || c.cand===e.cand);
}
function fields() { return [...$("fields").querySelectorAll("[name]")]; }
function values() { return Object.fromEntries(fields().map(n=>[n.name,n.value])); }
function saveDraft() { if(edit && edit.op!=="login")drafts.set(edit.key,values()); }
function showIssue(k) { if(edit) edit.issue=k; $("formIssue").textContent=k?tr(k):""; }
function dismiss(force=false) {
  if(!edit || edit.busy&&!force)return;
  saveDraft(); $("editor").close(); edit=null; $("fields").replaceChildren(); $("review").replaceChildren(); showIssue("");
}
function openForm(op,c,extra={}) {
  if(edit) return;
  const k=key(op,op==="create"?"":task,c?.id);
  const e={op,key:k,task,card:c?.id,cand:c?.cand,extra,busy:false,issue:"",seen:null};
  edit=e; $("formTitle").textContent=tr(op==="counter"?"notes":op==="search"?"searchQuery":op);
  $("fields").replaceChildren(); $("review").replaceChildren(); $("formIssue").textContent="";
  const ds=drafts.get(k)||{};
  function field(name,label,{choices,value="",multi=false,optional=false,secret=false}={}) {
    const n=el(choices?"select":multi?"textarea":"input"); n.name=name;
    if(choices) for(const [v,display] of choices){const o=el("option",display);o.value=v;n.append(o);}
    else if(!multi){n.type=secret?"password":"text";if(secret){n.autocomplete="off";n.spellcheck=false;}}
    n.required=!optional; n.value=Object.hasOwn(ds,name)?ds[name]:(choices && !choices.some(x=>x[0]===value)?choices[0]?.[0]||"":value);
    const title=el("span",tr(label));title.dataset.translate=label;
    $("fields").append(join(el("label"),title,n)); return n;
  }
  if(op==="login") field("code","loginCode",{secret:true});
  if(op==="search")field("q","searchQuery",{value:query});
  if(op==="create"){field("title","title");field("text","text",{multi:true});field("acceptance","acceptance",{multi:true});}
  if(op==="say"){
    field("text","text",{multi:true});
    field("to","to",{optional:true,choices:[["",tr("nobody")],...list(detail?.composer?.to).filter(id=>seatName(id)).map(id=>[id,seatName(id)])]});
    field("mode","mode",{choices:list(detail?.composer?.modes).map(m=>[m,tr(m)])});
  }
  if(op==="dispatch"){
    field("seat","seat",{choices:list(state?.seats).filter(s=>s.name).map(s=>[s.id,s.name])});
    field("role","role",{choices:[["dev",tr("dev")],["review",tr("review")]]});
    field("target","target",{optional:true,choices:[["","—"],...listCards().filter(x=>x.type==="candidate").map(x=>[x.cand,shortSHA(x.cand)])]});
  }
  if(op==="counter"){
    field("text","counter",{multi:true});field("path","path",{value:extra.path||"",optional:true});
    field("line","line",{optional:true}).inputMode="numeric";
  }
  if(isJudge(e))field("text","decisionNote",{multi:true});
  if(op==="open"||op==="send")$("review").append(hint(seatName(c.seat)));
  $("submit").classList.add("go");
  $("cancel").textContent=tr("close"); $("submit").textContent=tr(op==="counter"?"notes":op==="search"?"search":op);
  if(pendingUI.has(k))showIssue("retrySame");
  $("editor").showModal(); refreshReview(); (fields()[0]||$("cancel")).focus();
}
function refreshReview() {
  const e=edit;
  if(!e)return;
  $("formTitle").textContent=tr(e.op==="counter"?"notes":e.op==="search"?"searchQuery":e.op);
  for(const label of $("fields").querySelectorAll("[data-translate]"))label.textContent=tr(label.dataset.translate);
  $("submit").textContent=tr(e.op==="counter"?"notes":e.op==="search"?"search":e.op);
  const saved=pendingUI.get(e.key);
  $("fields").disabled=e.busy||!!saved; $("cancel").disabled=e.busy;
  let ok= e.op==="login" || e.op==="search" || allowed(e);
  const c=listCards().find(x=>x.id===e.card);
  if(isJudge(e)){
    const rv=c && c.cand===e.cand && e.task===task ? counterReview(listCards(),c) : {rows:[],seen:[],complete:false};
    const id=key(e.task,e.cand), diff=e.seen?newCounters(e.seen,rv.seen):[];
    if(diff.length){fresh.set(id,[...new Set([...(fresh.get(id)||[]),...diff])]);showIssue("changed");}
    e.seen=rv.seen.slice(); ok=ok && rv.complete;
    const ids=fresh.get(id)||[];
    children($("review"),[heading(3,tr("counter")),hint(shortSHA(e.cand)),...rv.rows.map(r=>counterRow(r,ids.includes(r.id))),
      !rv.complete?hint(tr("incomplete")):!rv.seen.length?hint(tr("noCounter")):null]);
    const j=verdictAction(rv.seen.length>0,e.op);
    $("submit").textContent=tr(j.label);$("submit").classList.toggle("go",j.primary);
  }
  // Only an already-issued, identical operation may be retried after a lost reply.
  // An uncertain judge retries the original seen. The host must deduplicate or reject it.
  const replayable = !!saved && ok;
  $("submit").disabled=e.busy || !(saved?replayable:ok);
  $("cancel").textContent=tr("close");
  if (e.issue) $("formIssue").textContent=tr(e.issue);
  if(saved)$("submit").textContent=tr("retry");
  if(!ok&&!saved&&!e.issue)showIssue(error?"readError":"unavailable");
}
function makeBody(e,v) {
  if(fields().some(n=>n.required&&!n.value.trim())) throw {code:"needFields",local:true};
  if(e.op==="create")return {title:v.title,text:v.text,acceptance:v.acceptance};
  if(e.op==="say"){
    if(!list(detail.composer?.modes).includes(v.mode)||v.to&&!list(detail.composer?.to).includes(v.to))throw {local:true,code:"unavailable"};
    return {text:v.text,to:v.to||null,mode:v.mode};
  }
  if(e.op==="dispatch"){
    const seat=list(state.seats).find(s=>s.id===v.seat), target=listCards().find(c=>c.type==="candidate"&&c.cand===v.target);
    if(!seat || v.target&&!target || v.role==="review"&&!target)throw {local:true,code:"needFields"};
    const author=target && list(state.seats).find(s=>s.id===target.seat);
    if(v.role==="review" && (seat.id===target.seat || seat.vendor && author?.vendor && seat.vendor===author.vendor))throw {local:true,code:"seatChanged"};
    return {seat:v.seat,role:v.role,...(v.target?{target:v.target}:{})};
  }
  if(e.op==="counter"){
    const path=v.path.trim(), s=v.line.trim(), line=Number(s);
    if(s && (!path||!/^[1-9]\d*$/.test(s)||!Number.isSafeInteger(line)))throw {local:true,code:"needFields"};
    return {cand:e.cand,text:v.text,...(path?{path}:{}),...(s?{line}:{})};
  }
  if(isJudge(e))return {cand:e.cand,verdict:e.op,text:v.text,seen:e.seen.slice()};
  return {};
}
let composing=false,suppress=false;
$("form").addEventListener("compositionstart",()=>{composing=true;});
$("form").addEventListener("compositionend",()=>{composing=false;suppress=true;setTimeout(()=>{suppress=false;},0);});
$("form").addEventListener("keydown",ev=>{
  if(ev.key==="Enter"){
    if(composing||ev.isComposing||ev.keyCode===229){suppress=true;setTimeout(()=>{suppress=false;},0);}
    else if(ev.target.tagName==="INPUT")ev.preventDefault(); // Tab to the submit button; Enter in text never commits.
  }
});
$("form").onsubmit=async ev=>{
  ev.preventDefault(); const e=edit;
  if(!e||e.busy||composing||suppress||$("submit").disabled)return;
  const v=values(); saveDraft(); let attempt;
  const clean=()=>{dismiss(true);drafts.delete(e.key);};
  try{
    if(e.op==="search"){if(!v.q.trim()){showIssue("needFields");return;}clean();go("search",{q:v.q});return;}
    if(e.op==="login"){
      if(!v.code.trim()){showIssue("needFields");return;}
      e.busy=true;refreshReview();await api("/ui/login",{code:v.code.trim()});clean();auth=true;invalidate();return;
    }
    attempt=pendingUI.get(e.key);
    if(!attempt){if(!allowed(e)){showIssue("unavailable");return;}attempt={url:routeFor(e),body:makeBody(e,v)};}
    e.busy=true;refreshReview();
    await writes.write(e.key,attempt.url,attempt.body,api);
    pendingUI.delete(e.key); clean();invalidate();
  }catch(err){
    if(e.op==="login"){if(fields()[0])fields()[0].value="";showIssue(err.status===400||err.status===401||err.status===403?"expired":"readError");}
    else if(err.local){showIssue(err.code);}
    else if(attempt){
      if(!err.definite){pendingUI.set(e.key,attempt);showIssue("retrySame");}
      else {
        pendingUI.delete(e.key);
        if(err.status===401){e.busy=false;requireLogin("session");return;}
        showIssue(err.status===413?"long":"writeError");
        if(isJudge(e)){
          const before=attempt.body.seen; await refresh();
          if(edit===e && !error){
            const c=listCards().find(x=>x.id===e.card);
            if(c){const added=newCounters(before,counterReview(listCards(),c).seen);
              if(added.length){fresh.set(key(e.task,e.cand),added);showIssue("changed");paint();}
            }
          }
        }
      }
    }else showIssue("writeError");
  }finally{e.busy=false;if(edit===e)refreshReview();}
};
$("cancel").onclick=()=>dismiss();
$("editor").addEventListener("cancel",ev=>{ev.preventDefault();dismiss();});
let savingLocale=false, localeIssue="";
function useLocale(next){
  locale=[...locales,"system"].includes(next)?next:"en";
  lang=language(locale,navigator.languages||[navigator.language]);$("language").value=locale;
  try{localStorage.setItem("murcott.language",locale);}catch{}
}
for(const [i,l] of [...locales,"system"].entries()){
  const option=el("option",["English","简体中文","繁體中文",tr("system")][i]);option.value=l;$("language").append(option);
}
$("language").value=locale;
async function setLocale(next) {
  if(!auth || savingLocale || !navigator.onLine)return;
  const pending=writes.pending("settings");
  if(pending) next=pending.body.locale;
  if(![...locales,"system"].includes(next))return;
  savingLocale=true;localeIssue="";renderLocale();
  try{await writes.write("settings","/ui/settings",{locale:next},api);useLocale(next);invalidate();}
  catch(err){
    if(err.status===401){requireLogin("session");return;}
    localeIssue=err.definite?"writeError":"retrySame";
  }finally{savingLocale=false;paint();}
}
$("language").onchange=()=>{
  const next=$("language").value;
  $("language").value=locale;setLocale(next);
};
function renderLocale(){
  const p=writes.pending("settings");
  $("language").disabled=savingLocale||!!p||!navigator.onLine;
  $("localeRetry").hidden=!p || savingLocale;
  $("localeRetry").disabled=!navigator.onLine;
  $("localeRetry").textContent=tr("retry");
  $("localeIssue").textContent=localeIssue?tr(localeIssue):"";
}
$("localeRetry").onclick=()=>setLocale(locale);
window.addEventListener("languagechange",()=>{if(locale==="system"){useLocale(locale);paint();}});
window.addEventListener("focus",()=>{if(auth && navigator.onLine)refresh();});
window.addEventListener("offline",()=>{stopRetry();epoch++;dropStream();loading=false;paint();refreshReview();});
window.addEventListener("online",()=>{invalidate();});
window.addEventListener("pageshow",ev=>{if(ev.persisted && auth)invalidate();});
function start(){
  const fragment=new URLSearchParams(location.hash.slice(1));
  if(!fragment.has("code")){paint();refresh();return;}
  const code=fragment.get("code");
  history.replaceState(history.state,"",location.pathname+location.search);
  auth=false;paint();
  api("/ui/login",{code}).then(()=>{auth=true;invalidate();},err=>{
    requireLogin(err.status===400||err.status===401||err.status===403?"expired":"readError");
  });
}
start();
