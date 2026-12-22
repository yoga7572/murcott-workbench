import en from "./en.mjs";
import hans from "./zh-Hans.mjs";
import hant from "./zh-Hant.mjs";
import {locales, language, list, can, shortSHA} from "./model.mjs";
import {age, elapsed, lasted} from "./timeline.mjs";

export const $ = id => document.getElementById(id);
const dict = {en, "zh-Hans": hans, "zh-Hant": hant};
// Device-local, and only ever a convenience: private browsing may refuse it.
export function recall(name, fallback) {
  try { return JSON.parse(localStorage.getItem("murcott." + name)) ?? fallback; } catch { return fallback; }
}
export function keep(name, value) {
  try { localStorage.setItem("murcott." + name, JSON.stringify(value)); } catch {}
}
export const phone = matchMedia("(max-width:760px)");
export const narrow = matchMedia("(max-width:1023px)");

export const S = {
  // where the reader is
  view: "", task: "", cand: "", dispatch: "", side: "changes", sideOpen: false, max: false, panel: "work",
  tabs: list(recall("tabs", [])).filter(x => typeof x === "string").slice(0, 12), path: "", query: "", all: false,
  // what the host said
  state: null, detail: null, diff: null, diffError: "", terminal: null, results: null, docs: null, docsError: "",
  acts: new Map(), over: new Map(),
  // connection
  auth: true, error: "", connected: false, last: null, loading: true, epoch: 0,
  // diff window
  fileOffset: 0, fileIndex: 0, cursors: [[0, -1]], spot: 0, want: null, look: "both", opened: new Map(), looked: recall("looked", {}),
  // words not sent yet, kept by place
  drafts: new Map(), inline: new Map(), pendingUI: new Map(), fresh: new Map(), jump: null,
  edit: null, lineEdit: null, ref: null, candidateRef: null,
  seen: recall("seen", {}), flags: list(recall("flags", [])), ruled: true, theme: recall("theme", "system"), pair: null
};
for (const k of ["seen", "looked"]) if (!S[k] || typeof S[k] !== "object" || Array.isArray(S[k])) S[k] = {};

let saved;
try { saved = localStorage.getItem("murcott.language"); } catch {}
export const lang = {setting: [...locales, "system"].includes(saved) ? saved : "en", now: "en"};
lang.now = language(lang.setting, navigator.languages || [navigator.language]);
export function useLocale(next) {
  lang.setting = [...locales, "system"].includes(next) ? next : "en";
  lang.now = language(lang.setting, navigator.languages || [navigator.language]);
  try { localStorage.setItem("murcott.language", lang.setting); } catch {}
}
export const has = key => Object.hasOwn(dict[lang.now], key);
export const tr = (key, vars) => {
  const s = has(key) ? dict[lang.now][key] : dict[lang.now].unknown;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m) : s;
};
// Why the host said no: a key, or a key with what fills its gaps.
export const words = issue => typeof issue === "string" ? tr(issue) : tr(issue.key, issue.vars);
// A reason this page has no words for is shown as the host wrote it, never as a bare "refused".
export const refusal = (code, detail = {}, why = "") => ({key: has("err_" + code) ? "err_" + code : "err_rejected", vars: {why, ...detail}});
// The same, with nodes in the gaps: "Asked {seat} to develop".
export const phrase = (key, vars) => tr(key).split(/(\{\w+\})/).filter(Boolean)
  .map(p => /^\{\w+\}$/.test(p) ? vars[p.slice(1, -1)] ?? "" : p);
export const num = n => typeof n === "number" ? new Intl.NumberFormat(lang.now).format(n) : tr("unknown");
export const count = (key, n) => tr(n === 1 ? key + "_one" : key, {n: num(n)});
// The space on a disk, as the Finder counts it.
export function space(n) {
  if (typeof n !== "number") return tr("sizeUnknown");
  const at = Math.min(3, Math.max(1, Math.floor(Math.log10(Math.max(n, 1)) / 3)));
  return new Intl.NumberFormat(lang.now, {style: "unit", unit: ["kilobyte", "megabyte", "gigabyte"][at - 1], maximumFractionDigits: 1}).format(n / 1000 ** at);
}
const ms = at => new Date(at ?? NaN).getTime();
const fmt = (at, o) => Number.isFinite(ms(at)) ? new Intl.DateTimeFormat(lang.now, o).format(new Date(at)) : "";
export const date = at => fmt(at, {dateStyle: "medium", timeStyle: "short"}) || tr("unknown");
export const clock = at => new Date(ms(at)).toDateString() === new Date().toDateString() ? fmt(at, {timeStyle: "short"}) :
  fmt(at, {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"});
export const ago = at => { const s = age(at, Date.now(), lang.now); return s === null ? "" : s || tr("now"); };
export const took = v => elapsed(v, lang.now);
export const tookExactly = v => lasted(v, lang.now);

export const key = (...parts) => JSON.stringify(parts);
export const present = s => s != null && s !== "";
export const strings = (...s) => s.filter(present).join(" · ");
export const cards = () => list(S.detail?.cards);
export const candidates = () => cards().filter(c => c.type === "candidate");
export const dispatches = () => cards().filter(c => c.type === "dispatch");
export const candidate = () => candidates().find(c => c.cand === S.cand);
export const docked = c => S.view === "task" && S.sideOpen && ["changes", "review"].includes(S.side) && S.cand === c.cand;
export const waitsForOwner = c => !c.verdict && (can(c, "PASS") || can(c, "FAIL"));
// A view has one inverted button. This is where it is: "panel", the id of a card, or null when it is left to the composer.
export function mainPlace() {
  if (S.view !== "task") return null;
  const waits = candidates().filter(c => can(c, "PASS") || can(c, "FAIL")), hand = d => d && (can(d, "open") || can(d, "send"));
  if (waits.some(docked)) return "panel";
  return waits.at(-1)?.id ?? dispatches().findLast(hand)?.id ?? null;
}
// The terminal of a round that a newer one of the same line took over. It stays open.
export const earlier = d => d.earlier ? tr("earlierRound") : null;
export const dispatchCard = () => dispatches().find(c => c.id === S.dispatch);
export const seat = id => list(S.state?.seats).find(s => s.id === id);
export const seatName = id => seat(id)?.name || "";
export const who = id => id === "owner" ? tr("you") : seatName(id) || tr("someAgent");
export const taskRow = id => list(S.state?.tasks).find(t => t.id === id);
// Cards always list their actions. A task or the project only does so to withhold one.
const offers = (o, op) => o != null && (!Array.isArray(o.actions) || o.actions.includes(op));
export const mayDo = op => op === "create" ? offers(S.state, op) :
  op === "say" ? offers(S.detail?.composer, op) : offers(S.detail, op) && offers(S.detail.task, op);
export {can, list, shortSHA};

export const backend = () => { const b = S.state?.terminal?.backend; return b ? b[0].toUpperCase() + b.slice(1) : tr("terminal"); };

// The seat's latest work, wherever it is.
export function seatWork(id) {
  let best = null;
  for (const [task, o] of S.over) for (const c of list(o.cards)) {
    if (c.type === "dispatch" && c.seat === id && c.stage !== "replaced" && (!best || String(c.at) > String(best.card.at)))
      best = {task, card: c, act: S.acts.get(c.id) ?? null};
  }
  return best;
}
// Busy means working at this moment. A seat that reported, stopped or waits for an answer is not.
export const active = c => { const s = S.acts.get(c.id)?.state; return !["received", "replaced"].includes(c.stage) && (s && s !== "unknown" ? s === "working" : c.stage === "sent" && !c.fault); };
export const seatBusy = s => { const w = seatWork(s.id); return s.state === "working" && (!w || active(w.card)); };
export const taskBusy = t => { const o = S.over.get(t.id); return t.stage === "working" && (!o || list(o.cards).some(c => c.type === "dispatch" && active(c))); };
export function lastAt(task) {
  let at = null;
  const take = v => { if (v && (at === null || Date.parse(v) > Date.parse(at))) at = v; };
  for (const c of list(S.over.get(task)?.cards)) { take(c.at); if (c.type === "dispatch") take(S.acts.get(c.id)?.items.at(-1)?.at); }
  return at;
}
export const unread = task => { const at = lastAt(task); return Boolean(at && S.seen[task] && Date.parse(at) > S.seen[task]); };
// Notes for a debrief that this device has not shown yet.
export const flags = task => list(S.state?.queues?.review).filter(x => x.task === task);
export const flagged = task => flags(task).some(x => !S.flags.includes(x.ref));
// Which pieces of a change were looked at, on this device only. Another commit starts from none.
export const looked = cand => list(S.looked[cand]);
export function look(cand, i, on) {
  const rest = looked(cand).filter(x => x !== i); delete S.looked[cand]; S.looked[cand] = on ? [...rest, i] : rest;
  for (const c of Object.keys(S.looked).slice(0, -40)) delete S.looked[c];
  keep("looked", S.looked);
}
