// The left side: an icon strip, then the seats and the projects with their tasks. A phone shows the tasks as a page.
import {S, seatBusy, tr, num, count, ago, list, seat, seatWork, seatName, lastAt, unread, flagged, taskRow, present, mayDo, keep, recall, strings, words, refusal, active} from "./state.mjs";
import {el, join, box, btn, rowBtn, hint, icon, avatar, spin, stageMark, said, named, copyText} from "./bits.mjs";
import {gist} from "./markdown.mjs";
import {toolKind, firstLine} from "./timeline.mjs";
import {show, spoken, paint} from "./net.mjs";

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
const keys = (mac, other) => el("kbd", isMac ? mac : other);
const time = at => present(ago(at)) ? el("time", ago(at), "age") : null;
const number = n => el("span", num(n), "count");
const seatStates = {idle: "idle", working: "working", received: "stage_received", fault: "fault", unknown: "unknown"};
const news = id => unread(id) || flagged(id) ? said(el("span", null, "dot new"), tr("unread")) : null;

// Everything in a task that waits for the owner, as the host lists it. A returned task may have no entry of its own.
export function waits(t) {
  const q = S.state?.queues ?? {}, rows = [...list(q.decide), ...list(q.anomalies).map(x => ({...x, bad: true}))].filter(x => x.task === t.id);
  const seatsOnly = rows.every(x => ["answer", "stopped"].includes(x.kind));
  if (t.needsMe && (!rows.length || seatsOnly && t.stage === "returned")) {
    const d = list(S.over.get(t.id)?.cards).findLast(c => c.type === "dispatch" && c.role !== "review" && c.stage !== "replaced");
    rows.push({task: t.id, ref: d?.id ?? null, text: null, kind: t.stage});
  }
  return rows;
}
const about = x => list(S.over.get(x.task)?.cards).find(c => c.id === x.ref);
// `form` is "need" for the row on the left and "next" for the line under the title.
export function step(x, form) {
  const c = about(x), vars = {seat: seatName(c?.seat ?? c?.by) || tr("someAgent"), n: num(c?.gen)};
  if (form === "next" && x.kind === "candidate" && typeof c?.gen !== "number") return tr("need_candidate");
  return tr(form + "_" + x.kind, vars);
}
export const goTo = x => show("task", x.kind === "candidate" ? {task: x.task, candidateRef: x.ref, ref: x.ref} : {task: x.task, ref: x.ref, ...(about(x)?.type === "dispatch" ? {dispatch: x.ref} : {})});

// Each task is in exactly one group. The newest movement comes first.
export function groups() {
  const g = {needs: [], doing: [], resting: [], accepted: []}, at = t => Date.parse(lastAt(t.id)) || 0;
  for (const t of list(S.state?.tasks)) (waits(t).length ? g.needs : t.stage === "working" ? g.doing : t.stage === "accepted" ? g.accepted : g.resting).push(t);
  for (const k in g) g[k] = g[k].map((t, i) => [t, at(t), i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(x => x[0]);
  return g;
}
function doing(t) {
  const d = list(S.over.get(t.id)?.cards).findLast(c => c.type === "dispatch" && c.stage !== "replaced" && c.stage !== "received"), last = S.acts.get(d?.id)?.items.findLast(x => x.kind === "tool");
  if (!d) return tr("stage_working");
  const name = seatName(d.seat) || tr("someAgent");
  return last && active(d) ? name + " " + tr("verb_" + toolKind(last.name)) + " " + firstLine(last.title, 80) : strings(name, tr(d.fault ? "fault_" + d.fault : "stage_" + d.stage));
}
function taskItem(t, line, go = () => show("task", {task: t.id})) {
  return rowBtn("task-" + t.id, "item task" + (line ? " wait" : ""), go, S.view === "task" && S.task === t.id,
    said(box("span", "lead", stageMark(t)), tr("stage_" + t.stage)),
    line ? box("span", "two", named(el("span", t.title, "top"), t.title), el("span", line, "sub")) : named(el("span", t.title, "top"), t.title),
    box("span", "end", time(lastAt(t.id)), news(t.id)));
}
const waitRow = t => { const [x] = waits(t); return taskItem(t, step(x, "need"), () => goTo(x)); };
const section = (k, n, rows) => { if (!rows.length) return null; const s = box("section", "group", box("div", "group-top", el("h3", tr(k)), number(n)), ...rows); s.dataset.key = "group-" + k; return s; };
const needsGroup = () => { const g = groups().needs; return section("needsYou", g.length, g.map(waitRow)); };
let accepted = false, folded = recall("folded", false) === true, setupHidden = recall("setupHidden", false) === true;
function taskGroups() {
  const g = groups(), done = g.accepted.length;
  if (!list(S.state?.tasks).length) return [hint(tr("noTasks"))];
  const fold = done ? rowBtn("accepted", "item task fold-row", () => { accepted = !accepted; paint(); }, false, box("span", "lead", icon("right", "turn" + (accepted ? " open" : ""))), el("span", tr("acceptedCount", {n: num(done)}), "top")) : null;
  fold?.setAttribute("aria-expanded", String(accepted));
  return [needsGroup(), section("doing", g.doing.length, g.doing.map(t => taskItem(t, doing(t)))),
    section("resting", g.resting.length + done, [...g.resting.map(t => taskItem(t)), fold, ...(accepted ? g.accepted.map(t => taskItem(t)) : [])])];
}
// One project for now. The host names it; this page adds none.
function project(open = !folded) {
  const p = S.state.project, name = p?.name || tr("tasks");
  const top = rowBtn("project", "project-name", () => { folded = !folded; keep("folded", folded); paint(); }, false, el("span", [...name][0].toUpperCase(), "mono-face"), named(el("span", name, "top"), name), icon("right", "turn" + (open ? " open" : "")));
  top.setAttribute("aria-expanded", String(open));
  return box("section", "project", box("div", "project-top", top,
    btn("docs", tr("docs"), () => show("docs", {path: ""}), {i: "book", quiet: true, cls: "icon-btn"}),
    mayDo("create") ? btn("add", tr("newTask"), () => newTask(), {i: "compose", quiet: true, cls: "icon-btn"}) : null), ...(open ? taskGroups() : []));
}

export function seatLine(s) {
  const w = seatWork(s.id), act = w?.act, last = act?.items.at(-1);
  if (act?.state === "waiting" || w?.card.fault === "awaiting_answer") return {text: tr("waitsShort"), at: last?.at ?? w.card.at, needs: true};
  if (last && spoken(act)) return {at: last.at, text: last.kind === "tool" ? strings(tr("verb_" + toolKind(last.name)), last.title) : gist(last.text), live: seatBusy(s)};
  if (w && s.state !== "idle") return {text: w.card.fault ? tr("fault_" + w.card.fault) : tr("stage_" + w.card.stage), at: w.card.at, live: seatBusy(s)};
  return {text: tr(seatStates[s.state] ?? "unknown"), at: w?.card.at ?? null, live: seatBusy(s)};
}
function seatRow(s) {
  const w = seatWork(s.id), line = seatLine(s);
  return rowBtn("seat-" + s.id, "item seat", () => w ? show("task", {task: w.task, dispatch: w.card.id}) : newTask(s.id), false, avatar(s.id),
    box("span", "two", el("span", s.name, "top"), el("span", line.text, "sub" + (line.needs ? " needs" : ""))),
    box("span", "end", time(line.at), line.live ? said(box("span", "moving", spin()), tr("working")) : null));
}
export function newTask(seatId) {
  if (seatId) S.drafts.set("new", {...(S.drafts.get("new") ?? {text: "", mode: ""}), to: seatId});
  show("new"); document.getElementById("chatText").focus({preventScroll: true});
}
// What keeps work from starting, each with the command that repairs it.
export const setupItems = () => list(S.state?.setup).map(({code, ...detail}, i) => {
  const n = box("div", "setup", icon("alert", "needs"), el("span", words(refusal(code, detail))),
    detail.fix ? btn("fix" + i, tr("copyFix"), ev => copyText(detail.fix, ev.currentTarget), {cls: "small"}) :
      code === "worktree_limit" && S.view !== "settings" ? btn("free-one", tr("showCopies"), () => show("settings"), {cls: "small"}) : null);
  n.dataset.key = "setup-" + code + i; return n;
});
function checklist() {
  const rows = setupItems(); if (!rows.length && setupHidden) return null;
  return box("section", "group checklist", box("div", "group-top", icon(rows.length ? "pending" : "done", rows.length ? "needs" : "good"), el("h2", tr("checklist")),
    rows.length ? number(rows.length) : btn("setup-hide", tr("hide"), () => { setupHidden = true; keep("setupHidden", true); paint(); }, {cls: "link"})),
    ...(rows.length ? rows : [hint(tr("checklistDone"))]));
}
export function strip(open, toggle) {
  const place = (k, i, label, on, go, n) => { const b = rowBtn("strip-" + k, "strip-btn", go, on, icon(i), n ? number(n) : null); named(b, n ? strings(label, num(n)) : label); return b; };
  const panel = v => () => { if (open && S.panel === v) return toggle(); S.panel = v; if (open) paint(); else toggle(); };
  return [place("work", "layers", tr("work"), open && S.panel === "work", panel("work")),
    place("needs", "bell", tr("needsYou"), open && S.panel === "needs", panel("needs"), groups().needs.length),
    place("tasks", "list", tr("taskList"), S.view === "tasks", () => show("tasks")),
    place("settings", "settings", tr("settings"), S.view === "settings", () => show("settings"))];
}
export function rail() {
  if (!S.state) return [];
  const only = S.panel === "needs";
  return [
    box("div", "rail-top", rowBtn("search", "field", () => show("search"), S.view === "search", icon("search"), el("span", tr("search")), keys("⌘K", "Ctrl K"))),
    box("div", "rail-body", ...(only ? [needsGroup() ?? hint(tr("nothingNeeds"))] : [
      checklist(),
      box("section", "group", box("div", "group-top", el("h2", tr("agents"))), ...list(S.state.seats).map(seatRow), list(S.state.seats).length ? null : hint(tr("noAgents"))),
      box("section", "group projects", box("div", "group-top", el("h2", tr("projects"))), project())]))];
}
export const tasksPage = () => box("div", "list-page", box("div", "page-top", el("h1", tr("taskList"))), S.state ? project(true) : null);
export function mobileNav() {
  const n = groups().needs.length;
  return [["tasks", "tasks", "tasks"], ["search", "search", "search"], ["settings", "settings", "settings"]].map(([v, i, label]) =>
    rowBtn("go-" + v, "", () => show(v), S.view === v, box("span", "nav-icon", icon(i), v === "tasks" && n ? number(n) : null), el("span", tr(label))));
}
