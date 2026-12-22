import {S, $, tr, keep, recall, cards, dispatches, lang, useLocale, list, seatWork, lastAt, phone, narrow, flags, waitsForOwner} from "./state.mjs";
import {gate, coalescer} from "./model.mjs";
import {mergeItems} from "./timeline.mjs";

// The page is painted by app.js; this module only says when.
const hooks = {paint() {}, settled() {}, signIn() {}};
export const onNet = h => Object.assign(hooks, h);
export const paint = () => hooks.paint();

const a = encodeURIComponent;
export function segment(id) {
  if (typeof id !== "string" || !id || id === "." || id === "..") throw Error("invalid id");
  return a(id);
}
export const taskURL = id => "/ui/tasks/" + segment(id);

// Refused before anything was done, although the status says the fault is on the host's side.
const SETTLED = ["checkout_failed", "terminal_unreachable"];
export async function api(url, body) {
  const res = await fetch(url, {method: body === undefined ? "GET" : "POST", credentials: "same-origin",
    cache: "no-store", redirect: "error", ...(body === undefined ? {signal: AbortSignal.timeout(20000)} : {headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)})});
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error("HTTP " + res.status), {status: res.status, code: data.code, why: data.error, detail: data.detail,
      definite: res.status >= 400 && res.status < 500 && res.status !== 408 || SETTLED.includes(data.code)});
  }
  if (body !== undefined) return res.json().catch(() => ({})); // the write happened either way
  const data = await res.json();
  if (!data || data.protocol !== 1) throw new Error("protocol");
  return data;
}
export const writes = gate(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join(""));

// --- the diff stays in a worker; only the visible window reaches the page
let worker = null, job = 0, sliceSeq = 0;
const jobs = new Map();
function diffRead(url, load, cand, cs, reset = false) {
  if (!worker) {
    worker = new Worker(new URL("./diff-worker.mjs", import.meta.url), {type: "module"});
    worker.onmessage = ({data: r}) => {
      const p = jobs.get(r.id); if (!p) return; jobs.delete(r.id);
      if (r.error) p.reject(Object.assign(Error("diff"), {status: r.status})); else p.resolve(r.value);
    };
    worker.onerror = () => {
      for (const p of jobs.values()) p.reject(Error("diff"));
      jobs.clear(); worker.terminate(); worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++job; jobs.set(id, {resolve, reject});
    worker.postMessage({id, url, load, index: reset ? 0 : S.fileIndex, offset: reset ? 0 : S.fileOffset, cursor: reset ? [0, -1] : S.cursors.at(-1), spot: reset ? 0 : S.want,
      notes: list(cs).filter(c => c.type === "counter" && c.cand === cand && c.path).map(({id, path, line}) => ({id, path, line}))});
  });
}
// The answer says where the place that was asked for is.
function adopt(d) {
  if (d?.cursors) Object.assign(S, {fileIndex: d.index, fileOffset: d.offset, cursors: d.cursors, want: null});
  S.diff = d;
}
const first = () => ({fileIndex: 0, fileOffset: 0, cursors: [[0, -1]], spot: 0, want: null});
export function sliceDiff() {
  if (!S.cand) return;
  const token = ++sliceSeq, e = S.epoch, cand = S.cand;
  diffRead(taskURL(S.task) + "/diff?cand=" + a(cand), false, cand, S.detail?.cards).then(d => {
    if (e === S.epoch && token === sliceSeq && d.cand === S.cand) { adopt(d); paint(); }
  }, () => { if (e === S.epoch && token === sliceSeq) invalidate(); });
}
export const showsDiff = () => S.view === "task" && S.sideOpen && ["changes", "review"].includes(S.side);

// --- live updates
let stream = null, rev = null, retryTimer = null, retryDelay = 1000, liveTimer = null;
export function dropStream() { stream?.close(); stream = null; S.connected = false; rev = null; }
function events() {
  if (stream || !S.auth || !navigator.onLine) return;
  const s = new EventSource("/ui/events"); stream = s;
  s.onopen = () => { if (stream !== s) return; rev = null; S.connected = true; paint(); refresh(); };
  s.onerror = () => { if (stream !== s) return; S.connected = false; if (s.readyState === EventSource.CLOSED) stream = null; paint(); refresh(); };
  s.onmessage = ev => {
    if (stream !== s) return;
    try { const v = JSON.parse(ev.data).rev; if (!Number.isSafeInteger(v) || v !== rev) { rev = v; refresh(); } }
    catch { refresh(); }
  };
}
export function invalidate() { S.epoch++; S.loading = true; S.error = ""; paint(); refresh(); }
export function stopRetry() { clearTimeout(retryTimer); retryTimer = null; }
function retryRead() {
  if (retryTimer || !S.auth || !navigator.onLine) return;
  retryTimer = setTimeout(() => { retryTimer = null; refresh(); }, retryDelay);
  retryDelay = Math.min(30000, retryDelay * 2);
}
export function requireLogin(message) {
  stopRetry(); clearTimeout(liveTimer);
  S.auth = false; dropStream();
  S.state = S.detail = S.diff = S.terminal = S.results = S.docs = S.pair = null;
  S.acts.clear(); S.over.clear();
  S.error = "session"; hooks.signIn(message);
}

// --- what the agents said and did
export async function readActivity(task, card) {
  if (card.stage === "pending") return false;
  const was = S.acts.get(card.id), over = ["received", "replaced"].includes(card.stage);
  if (was?.closed && over) return false;
  const act = was ? {...was} : {dispatch: card.id, seat: card.seat, source: "none", state: "unknown", cursor: null, items: []};
  let news = !was;
  try {
    for (let page = 0; page < 20; page++) {
      const r = await api(taskURL(task) + "/activity?dispatch=" + a(card.id) + (act.cursor ? "&after=" + a(act.cursor) : ""));
      if (r.dispatch !== card.id) throw new Error("identity");
      news ||= list(r.items).length > 0 || r.state !== act.state || r.source !== act.source;
      act.items = mergeItems(act.items, r.items);
      act.source = r.source; act.state = r.state; act.missing = false;
      const stuck = !r.more || r.cursor === act.cursor;
      act.cursor = r.cursor ?? act.cursor;
      if (stuck) break;
    }
    act.closed = over && act.source === "session" && act.state !== "working";
  } catch (err) {
    if (err.status === 401) throw err;
    news ||= !act.missing;
    act.missing = true; // the terminal stands in for it
  }
  S.acts.set(card.id, act);
  return news;
}
export const activities = () => dispatches().map(d => S.acts.get(d.id)).filter(Boolean);
export const spoken = act => act && !act.missing && act.source === "session" || act?.items.length > 0;
const running = () => dispatches().filter(d => ["working", "waiting"].includes(S.acts.get(d.id)?.state) || ["opened", "sent", "ended"].includes(d.stage));
function follow() {
  clearTimeout(liveTimer);
  if (!S.auth || S.view !== "task" || !running().length) return;
  liveTimer = setTimeout(async () => {
    if (document.hidden || !navigator.onLine) return follow();
    const e = S.epoch, t = S.task;
    try {
      const news = await Promise.all(running().map(d => readActivity(t, d)));
      if (e === S.epoch && news.some(Boolean)) paint();
    } catch (err) { if (err.status === 401) return requireLogin("session"); }
    if (e === S.epoch) follow();
  }, 2500);
}
// Rows on the left need the last line and age of work that is not open. Never more than a dozen tasks.
let surveyed = 0, surveying = false, surveyTimer = null;
async function survey() {
  const wait = surveyed + 4000 - Date.now();
  if (surveying || wait > 0) { surveyTimer ??= setTimeout(() => { surveyTimer = null; if (S.auth) survey(); }, Math.max(wait, 1000)); return; }
  surveying = true;
  try {
    const rows = list(S.state?.tasks), busy = rows.filter(t => t.stage !== "accepted").slice(0, 12);
    const todo = [...busy, ...rows.filter(t => t.stage === "accepted").slice(0, 12).filter(t => S.over.get(t.id)?.stage !== t.stage)];
    let news = false;
    for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(async t => {
      if (t.id === S.task && S.detail) return;
      const d = await api(taskURL(t.id)).catch(err => { if (err.status === 401) throw err; return null; });
      if (d) { S.over.set(t.id, {stage: t.stage, cards: d.cards}); news = true; }
    }));
    for (const s of list(S.state?.seats)) {
      const w = seatWork(s.id);
      if (w && w.task !== S.task) news = await readActivity(w.task, w.card) || news;
    }
    surveyed = Date.now();
    if (news) paint();
  } catch (err) { if (err.status === 401) requireLogin("session"); }
  finally { surveying = false; }
}
function markSeen() {
  if (S.view !== "task" || !S.task || document.hidden) return;
  const notes = S.sideOpen && S.side === "record" ? flags(S.task).filter(x => !S.flags.includes(x.ref)) : [];
  if (notes.length) { S.flags = [...S.flags, ...notes.map(x => x.ref)].slice(-400); keep("flags", S.flags); }
  const at = Date.parse(lastAt(S.task));
  if (Number.isFinite(at) && at !== S.seen[S.task]) {
    S.seen[S.task] = at;
    for (const id of Object.keys(S.seen).slice(0, -200)) delete S.seen[id];
    keep("seen", S.seen);
  }
}

// --- where to go
export function remember(task) {
  if (task && !S.tabs.includes(task)) { S.tabs.push(task); if (S.tabs.length > 8) S.tabs.shift(); }
  keep("tabs", S.tabs);
}
export function show(view, o = {}) {
  const changed = o.task !== undefined && o.task !== S.task;
  if (changed) Object.assign(S, {task: o.task, detail: null, cand: "", dispatch: "", terminal: null, diff: null, all: false});
  if (view !== S.view || changed || o.cand !== undefined) S.lineEdit = S.jump = null;
  if (o.cand !== undefined && o.cand !== S.cand) Object.assign(S, {cand: o.cand, diff: null, ...first(), want: 0});
  if (o.dispatch !== undefined && o.dispatch !== S.dispatch) Object.assign(S, {dispatch: o.dispatch, terminal: null});
  if (o.side) { S.side = o.side; S.sideOpen = true; }
  else if (narrow.matches && (view !== S.view || changed)) S.sideOpen = false;
  if (o.path !== undefined && o.path !== S.path) { S.path = o.path; S.docs = S.docs && {...S.docs, path: null, text: null}; }
  S.candidateRef = o.candidateRef ?? null; S.ref = o.ref ?? null;
  if (view === "task") remember(S.task);
  if (view !== "settings") S.pair = null;
  const moved = view !== S.view || changed;
  S.view = view;
  if (moved) { $("main").scrollTop = 0; $("main").dataset.stick = "1"; }
  invalidate();
}
export function closeTab(id) {
  const i = S.tabs.indexOf(id); if (i < 0) return;
  S.tabs.splice(i, 1); keep("tabs", S.tabs);
  if (S.view !== "task" || S.task !== id) return paint();
  const next = S.tabs[i] ?? S.tabs[i - 1];
  if (next) show("task", {task: next}); else show("new");
}
function firstView(tasks) {
  if (!tasks.length) return ["new"];
  if (phone.matches) return ["tasks"];
  const open = recall("open", ""), pick = tasks.find(t => t.id === open) ?? tasks.find(t => t.needsMe) ?? tasks.find(t => t.stage === "working") ?? tasks[0];
  return ["task", pick.id];
}

export const refresh = coalescer(async () => {
  if (!S.auth || !navigator.onLine) { S.loading = false; paint(); return; }
  const e = S.epoch;
  try {
    const s = await api("/ui/state");
    if (e !== S.epoch) return;
    const rows = list(s.tasks);
    S.tabs = S.tabs.filter(id => rows.some(t => t.id === id));
    if (!S.view || S.view === "task" && !rows.some(t => t.id === S.task)) {
      const [view, task = ""] = firstView(rows);
      Object.assign(S, {view, task, detail: null, cand: "", dispatch: "", diff: null, terminal: null});
      $("main").dataset.stick = "1";
      if (task) remember(task);
    }
    const t = S.view === "task" ? S.task : "";
    const d = t ? await api(taskURL(t)) : null;
    if (e !== S.epoch) return;
    if (d && d.task?.id !== t) throw new Error("identity");
    const cs = list(d?.cards).filter(c => c.type === "candidate"), ds = list(d?.cards).filter(c => c.type === "dispatch");
    const c = S.candidateRef ? cs.find(c => c.id === S.candidateRef) : cs.find(c => c.cand === S.cand) ?? cs.at(-1);
    const dp = ds.find(x => x.id === S.dispatch) ?? ds.findLast(x => x.stage !== "replaced") ?? ds.at(-1);
    const sliceAt = sliceSeq, soft = err => { if (err.status === 401) throw err; return {failed: err.status || 1}; };
    // The conversation comes first. A part that fails is named where it belongs, not over the whole page.
    await Promise.all(ds.slice(-8).map(x => readActivity(t, x)));
    if (e !== S.epoch) return;
    const silent = dp && dp.stage !== "pending" && (!spoken(S.acts.get(dp.id)) || S.acts.get(dp.id).state === "waiting");
    const wantDocs = S.view === "docs";
    const [df, tm, rs, dc] = await Promise.all([
      c && (showsDiff() || waitsForOwner(c)) ? diffRead(taskURL(t) + "/diff?cand=" + a(c.cand), true, c.cand, d.cards, c.cand !== S.cand).catch(soft) : null,
      dp && (S.sideOpen && S.side === "terminal" || silent) ? api(taskURL(t) + "/terminal?dispatch=" + a(dp.id)).catch(soft) : null,
      S.view === "search" && S.query ? api("/ui/search?q=" + a(S.query) + "&scope=project").catch(soft) : null,
      wantDocs ? api("/ui/docs" + (S.path ? "?path=" + a(S.path) : "")).catch(soft) : null]);
    if (e !== S.epoch) return;
    if (df && !df.failed && df.cand !== c.cand || tm && !tm.failed && tm.dispatch !== dp.id) throw new Error("identity");
    if (S.cand !== (c?.cand || "")) Object.assign(S, first());
    if (!writes.pending("settings") && lang.setting !== (s.locale ?? "en")) useLocale(s.locale ?? "en");
    S.state = s; S.detail = d; S.cand = c?.cand || ""; S.dispatch = dp?.id || "";
    if (d) { S.over.set(t, {stage: rows.find(x => x.id === t)?.stage, cards: d.cards}); keep("open", t); }
    S.diffError = df?.failed ? "diffError" : "";
    if (sliceSeq === sliceAt || !df) adopt(df?.failed ? null : df); else sliceDiff();
    S.terminal = tm?.failed ? null : tm; S.results = rs;
    if (wantDocs) { S.docsError = dc.failed ? "docsError" : ""; if (!dc.failed) S.docs = dc; }
    S.error = ""; S.last = Date.now(); stopRetry(); retryDelay = 1000;
    markSeen(); events(); follow(); survey();
  } catch (err) {
    if (e !== S.epoch) return;
    if (err.status === 401) requireLogin("session"); else { S.error = "readError"; retryRead(); }
  } finally { if (e === S.epoch) { S.loading = false; paint(); hooks.settled(); } }
});
