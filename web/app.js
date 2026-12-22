import en from "./en.mjs";
import hans from "./zh-Hans.mjs";
import hant from "./zh-Hant.mjs";
import {locales, language, list, can, fact, cardView, counterReview, newCounters, diffPage, links, gate, coalescer} from "./model.mjs";
import {el, join, button, children} from "./dom.mjs";

const $ = id => document.getElementById(id);
const dict = {en, "zh-Hans":hans, "zh-Hant":hant};
let saved;
try { saved = localStorage.getItem("murcott.language"); } catch {}
let locale = saved || "en";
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
const selectedTask = () => list(state?.tasks).find(t => t.id === task);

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
      ["talk","seats"].includes(view) && dp ? api(taskURL(t)+"/terminal?dispatch="+a(dp.id)) : null,
      view === "search" && query ? api("/ui/search?q="+a(query)+"&scope=project") : null,
      view === "docs" ? api("/ui/docs"+(path ? "?path="+a(path) : "")) : null]);
    if (e !== epoch) return;
    if (d && d.task?.id !== t || df && df.cand !== c?.cand || tm && tm.dispatch !== dp?.id) throw new Error("identity");
    if (cand !== (c?.cand || "")) { fileIndex = fileOffset = 0; cursors = [[0,-1]]; }
    if (!savingLocale) useLocale(s.locale ?? locale);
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
  $("connection").textContent = auth ? tr(l.status)+" · "+tr("last")+": "+date(l.last) : tr("login");
}
function nav(k,label,v,opts,on) { return B(k,label,() => go(v,opts),on ?? (view === v)); }
function queueButtons(){
  return ["decide","anomalies","review"].map(q => nav("queue-"+q,tr(q==="review"?"reviewQueue":q)+" · "+num(state?.queues?.[q]?.length),"decide",{queue:q},view==="decide" && queue===q));
}
function taskButtons() {
  return list(state?.tasks).map(t => nav("task-"+t.id,f(t.title)+" · "+tr(t.stage),"talk",{task:t.id},view==="talk" && task===t.id));
}
function seatList() {
  return list(state?.seats).map(s => el("p",f(s.name)+" · "+tr(s.state),"",s.id));
}
function rail() {
  const logo = el("img"); logo.src = "./icon.svg"; logo.alt = "";
  return [block("div","brand",logo,el("strong","Murcott")),
    block("section","",queueButtons()),block("section","",heading(2,f(state?.project?.name)),taskButtons(),readActions("create")?action("create"):null),
    block("section","",nav("search",tr("search"),"search"),nav("docs",tr("docs"),"docs")),
    block("section","",heading(2,tr("seats")),seatList()),hint(tr("backend")+": "+f(state?.terminal?.backend)+" · "+tr("reachable")+": "+(typeof state?.terminal?.reachable==="boolean"?tr(state.terminal.reachable?"yes":"no"):tr("unknown")))];
}
function paint() {
  document.documentElement.lang = lang;
  $("language").lastElementChild.textContent = tr("system");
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
  scroller.scrollTop = before;
}
function action(op, c, extra = {}) {
  const label = op === "PASS" && counterReview(listCards(),c).seen.length ? "keepCounters" : op === "counter" ? "notes" : op;
  return B(key(op,c?.id,extra),tr(label),() => openForm(op,c,extra),false,op==="PASS" || op==="say" ? "go":"");
}
function card(c) {
  const n = el("article",null,c.type === "message" ? "bubble"+(c.by==="owner"?" mine":"") : "card"+(c.type==="candidate"?" candidate":""),c.id);
  n.dataset.ref = c.id; n.tabIndex = -1;
  const m = cardView(c,tr,lang);
  join(n,el("strong",m.title),hint(m.by+" · "+m.at),m.body?el("p",m.body,"body"):null);
  const dl = el("dl");
  for (const [k,v] of m.info) join(dl,el("dt",k),el("dd",v));
  if (m.info.length) n.append(dl);
  if (c.unsigned === true) n.append(hint(tr("unsigned")));
  if (c.type === "candidate") n.append(nav("changes",tr("diff"),"evidence",{cand:c.cand},false));
  if (c.type === "dispatch") n.append(bar(nav("term",tr("terminal"),"seats",{dispatch:c.id},false),
    ["open","send"].filter(op=>can(c,op)).map(op=>action(op,c))));
  return n;
}
function taskLinks() {
  return bar(nav("all",tr("tasks"),"tasks"),nav("evidence",tr("evidence"),"evidence"));
}
function terminalPanel() {
  return block("section","stack",heading(2,tr("terminal")),
    bar(listCards().filter(c=>c.type==="dispatch").map(c=>nav("term-"+c.id,f(c.seat)+" · "+f(c.id),view,{dispatch:c.id},c.id===dispatch))),
    !terminal ? empty() : block("div","",hint(f(terminal.seat)+" · "+tr(terminal.state)+" · "+date(terminal.at)),terminal.truncated?hint(tr("truncated")):null,el("pre",list(terminal.lines).join("\n"),"console","output")));
}
function tasksPage() {
  return block("section","pane stack",heading(1,tr("tasks")),bar(readActions("create")?action("create"):null,nav("search",tr("search"),"search"),nav("docs",tr("docs"),"docs")),
    taskButtons().length?taskButtons():empty());
}
function talkPage() {
  if (!detail) return block("section","pane",heading(1,tr("talk")),taskLinks(),loading?hint(tr("loading")):hint(tr("choose")),readActions("create")?action("create"):null);
  return block("div","grid",block("section","pane stack",taskLinks(),heading(1,f(detail.task.title)),hint(tr("acceptance")+": "+f(detail.task.acceptance)),
    listCards().length?listCards().map(card):empty(),readActions("say")?block("div","panel",action("say")):null),
    block("aside","pane stack",heading(2,tr("dispatch")),readActions("dispatch")?action("dispatch"):null,terminalPanel()));
}
function queuePage() {
  const qs = list(state?.queues?.[queue]);
  return block("section","pane stack",heading(1,tr(queue==="review"?"reviewQueue":queue)),bar(queueButtons()),
    qs.length ? qs.map((x,i) => {
      const t = list(state?.tasks).find(t=>t.id===x.task);
      return block("article","card",heading(2,f(t?.title)),hint(tr(x.kind)),el("p",f(x.text),"body"),
        B("visit"+i,tr("detail"),()=>{if(x.kind==="candidate")go("evidence",{task:x.task,candidateRef:x.ref});else go("talk",{task:x.task,ref:x.ref});}));
    }) : empty());
}
function counterRow(r,added) {
  return block("article","card"+(added?" new":""),el("strong",tr(added?"new":"counter")+" · "+f(r.id)),
    hint(tr(r.open===true?"unresolved":r.open===false?"resolved":"unknown")+" · "+f(r.path)+":"+num(r.line)),el("p",f(r.text),"body"));
}
function diffPanel(c) {
  const p = block("section","pane stack",heading(1,tr("diff")),hint(tr("sha")+": "+f(c.cand)+" · "+tr("base")+": "+f(c.base)));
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
  join(p,navFiles,heading(2,f(file.path)),hint(tr(file.status)+" · +"+num(file.adds)+" / −"+num(file.dels)));
  if(file.binary) return join(p,hint(tr("binary")));
  if(file.truncated) p.append(hint(tr("truncated")));
  const page=diff.page, table = el("table"), body = el("tbody");
  const head = el("tr");
  for(const label of ["oldLine","newLine","text"]) {const th=el("th",tr(label));th.scope="col";head.append(th);}
  table.append(join(el("thead"),head),body);
  for(const r of page.rows) {
    const row=el("tr",null,r.header!==undefined?"hunk":r.k==="+"?"add":r.k==="-"?"del":"");
    if(r.header!==undefined) {const cell=el("td",f(r.header));cell.colSpan=3;row.append(cell);}
    else join(row,el("td",r.o==null?"":num(r.o)),el("td",r.n==null?"":num(r.n)),el("td",f(r.k)+" "+f(r.t)));
    body.append(row);
  }
  const sc=block("div","diff",table);sc.tabIndex=0;sc.setAttribute("aria-label",tr("diff"));
  return join(p,sc,bar(cursors.length>1?B("prev",tr("previous"),()=>{cursors.pop();sliceDiff();}):null,
    page.next?B("next",tr("next"),()=>{cursors.push(page.next);sliceDiff();}):null));
}
function evidencePage() {
  const c=candidate();
  if (!c) return block("section","pane stack",heading(1,tr("evidence")),taskLinks(),loading?hint(tr("loading")):empty());
  const rv=counterReview(listCards(),c), ids=fresh.get(key(task,c.cand)) || [];
  const panel=block("aside","pane stack",bar(listCards().filter(x=>x.type==="candidate").map(x=>nav(x.id,f(x.cand),"evidence",{cand:x.cand},x.id===c.id))),
    heading(2,tr("acceptance")),el("p",f(detail?.task?.acceptance),"body"),heading(2,tr("receipt")),el("p",f(c.receipt?.text),"body"),
    heading(2,tr("counter")),rv.rows.length?rv.rows.map(r=>counterRow(r,ids.includes(r.id))):hint(tr(rv.complete?"noCounter":"incomplete")),
    can(c,"counter")?action("counter",c,{path:diff?.file?.path || ""}):null);
  if (rv.complete) panel.append(bar(["FAIL","PASS"].filter(op=>can(c,op)).map(op=>action(op,c))));
  else panel.append(hint(tr("incomplete")));
  if(c.unsigned===true)panel.append(hint(tr("unsigned")));
  return block("div","grid",diffPanel(c),panel);
}
function searchPage() {
  const p=block("section","pane stack",heading(1,tr("search")),bar(B("searchQuery",query||tr("searchQuery"),()=>openForm("search")),nav("tasks",tr("tasks"),"tasks")));
  if(!results) return join(p,loading?hint(tr("loading")):empty());
  join(p,hint(tr("shown")+": "+num(results.shown)+" · "+tr("total")+": "+num(results.total)),results.truncated?hint(tr("truncated")):null);
  const hits=list(results.hits);
  if(!hits.length)p.append(empty());
  hits.forEach((h,i)=>p.append(block("article","card",hint(tr(h.source)+" · "+f(h.ref)+" · "+date(h.at)),el("p",f(h.text),"body"),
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
      bar(list(docs?.files).map(p=>nav(p,p,"docs",{path:p},p===docs.path))),docs?heading(2,f(docs.path)):null,docs?el("pre",f(docs.text)):empty());
    case "seats": return block("section","pane stack",heading(1,tr("seats")),seatList().length?seatList():empty(),terminalPanel());
  }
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
    $("fields").append(join(el("label"),el("span",tr(label)),n)); return n;
  }
  if(op==="login") field("code","loginCode",{secret:true});
  if(op==="search")field("q","searchQuery",{value:query});
  if(op==="create"){field("title","title");field("text","text",{multi:true});field("acceptance","acceptance",{multi:true});}
  if(op==="say"){
    field("text","text",{multi:true});
    field("to","to",{optional:true,choices:[["",tr("nobody")],...list(detail?.composer?.to).map(id=>[id,list(state?.seats).find(s=>s.id===id)?.name??id])]});
    field("mode","mode",{choices:list(detail?.composer?.modes).map(m=>[m,tr(m)])});
  }
  if(op==="dispatch"){
    field("seat","seat",{choices:list(state?.seats).map(s=>[s.id,f(s.name)])});
    field("role","role",{choices:[["dev",tr("dev")],["review",tr("review")]]});
    field("target","target",{optional:true,choices:[["","—"],...listCards().filter(x=>x.type==="candidate").map(x=>[x.cand,x.cand])]});
  }
  if(op==="counter"){
    field("text","counter",{multi:true});field("path","path",{value:extra.path||"",optional:true});
    field("line","line",{optional:true}).inputMode="numeric";
  }
  if(isJudge(e))field("text","decisionNote",{multi:true});
  if(op==="open"||op==="send")$("review").append(hint(f(c.seat)+" · "+f(c.id)));
  $("cancel").textContent=tr("close"); $("submit").textContent=tr(op==="counter"?"notes":op==="search"?"search":op);
  if(pendingUI.has(k))showIssue("retrySame");
  $("editor").showModal(); refreshReview(); (fields()[0]||$("cancel")).focus();
}
function refreshReview() {
  const e=edit;
  if(!e)return;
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
    children($("review"),[heading(3,tr("counter")),hint(f(e.cand)),...rv.rows.map(r=>counterRow(r,ids.includes(r.id))),
      !rv.complete?hint(tr("incomplete")):!rv.seen.length?hint(tr("noCounter")):null]);
    $("submit").textContent=tr(e.op==="PASS"&&rv.seen.length?"keepCounters":e.op);
  }
  // Only an already-issued, identical operation may be retried after a lost reply.
  // An uncertain judge retries the original seen. The host must deduplicate or reject it.
  const replayable = !!saved && ok;
  $("submit").disabled=e.busy || !(saved?replayable:ok);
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
let savingLocale=false;
function useLocale(next){
  if(next===locale)return;
  locale=next;lang=language(locale,navigator.languages||[navigator.language]);$("language").value=locale;
  try{localStorage.setItem("murcott.language",locale);}catch{}
}
for(const [i,l] of [...locales,"system"].entries()){const option=el("option",["English","简体中文","繁體中文"][i]);option.value=l;$("language").append(option);}
$("language").value=locale; $("language").onchange=async()=>{
  const before=locale;useLocale($("language").value);paint();
  if(!auth)return;
  savingLocale=true;
  try{await writes.write("settings:"+locale,"/ui/settings",{locale},api);}
  catch{useLocale(before);error="writeError";}
  finally{savingLocale=false;paint();}
};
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
