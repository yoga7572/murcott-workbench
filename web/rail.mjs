// The left side, and the same lists as whole pages on a phone.
import {S, seatBusy, tr, num, ago, list, seat, seatWork, lastAt, unread, taskRow, present, mayDo, strings} from "./state.mjs";
import {el, join, box, btn, rowBtn, hint, icon, avatar, spin, stageMark, said, named} from "./bits.mjs";
import {gist} from "./markdown.mjs";
import {toolKind, firstLine} from "./timeline.mjs";
import {show, spoken} from "./net.mjs";

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
export const keys = (mac, other) => el("kbd", isMac ? mac : other);
const section = (title, extra, ...rows) => box("section", "group", box("div", "group-top", el("h2", title), extra), ...rows);
const time = at => present(ago(at)) ? el("time", ago(at), "age") : null;
const seatStates = {idle: "idle", working: "working", received: "stage_received", fault: "fault", unknown: "unknown"};

export function needItems() {
  const q = S.state?.queues ?? {};
  const rows = [...list(q.decide), ...list(q.anomalies).map(x => ({...x, bad: true}))];
  // The host lists every seat that waits. A task can need the owner without one: returned work has no next round.
  for (const t of list(S.state?.tasks)) {
    const mine = rows.filter(x => x.task === t.id), seatsOnly = mine.every(x => ["answer", "stopped"].includes(x.kind));
    if (!t.needsMe || mine.length && !(seatsOnly && t.stage === "returned")) continue;
    const d = list(S.over.get(t.id)?.cards).findLast(c => c.type === "dispatch" && c.role !== "review" && c.stage !== "replaced");
    rows.push({task: t.id, ref: d?.id ?? null, text: null, kind: t.stage});
  }
  return rows;
}
export function needRow(x) {
  const t = taskRow(x.task), c = list(S.over.get(x.task)?.cards).find(c => c.id === x.ref), id = c?.seat ?? c?.by;
  const line = present(x.text) ? firstLine(x.text, 120) : c?.type === "candidate" ? firstLine(c.note, 120) || tr("need_candidate") : tr("need_" + x.kind);
  const go = () => show("task", x.kind === "candidate" ? {task: x.task, candidateRef: x.ref, ref: x.ref, side: "review"} : {task: x.task, ref: x.ref, ...(c?.type === "dispatch" ? {dispatch: x.ref} : {})});
  return rowBtn("need-" + x.kind + "-" + (x.ref ?? x.task), "item need", S.auth ? go : null, false,
    seat(id) ? avatar(id) : box("span", "lead", icon(x.bad ? "alert" : "inbox", x.bad ? "bad" : "needs")),
    box("span", "two", el("span", t?.title || tr("task"), "top"), el("span", line, "sub")),
    box("span", "end", time(c?.at), box("span", "dot " + (x.bad ? "bad" : "needs"))));
}
export function seatLine(s) {
  const w = seatWork(s.id), act = w?.act, last = act?.items.at(-1);
  if (act?.state === "waiting" || w?.card.fault === "awaiting_answer") return {text: tr("waitsShort"), at: last?.at ?? w.card.at, needs: true};
  if (last && spoken(act)) return {at: last.at, text: last.kind === "tool" ? strings(tr("verb_" + toolKind(last.name)), last.title) : gist(last.text), live: seatBusy(s)};
  if (w && s.state !== "idle") return {text: w.card.fault ? tr("fault_" + w.card.fault) : tr("stage_" + w.card.stage), at: w.card.at, live: seatBusy(s)};
  return {text: tr(seatStates[s.state] ?? "unknown"), at: w?.card.at ?? null, live: seatBusy(s)};
}
export function seatRow(s) {
  const w = seatWork(s.id), line = seatLine(s), on = S.view === "task" && w?.task === S.task && w.card.id === S.dispatch;
  const go = () => w ? show("task", {task: w.task, dispatch: w.card.id}) : newTask(s.id);
  return rowBtn("seat-" + s.id, "item seat", go, on, avatar(s.id),
    box("span", "two", el("span", s.name, "top"), el("span", line.text, "sub" + (line.needs ? " needs" : ""))),
    box("span", "end", time(line.at), line.live ? said(box("span", "moving", spin()), tr("working")) : w && unread(w.task) ? said(el("span", null, "dot new"), tr("unread")) : null));
}
export const taskItem = t => rowBtn("task-" + t.id, "item task", () => show("task", {task: t.id}), S.view === "task" && S.task === t.id,
  said(box("span", "lead", stageMark(t)), tr("stage_" + t.stage)), named(el("span", t.title, "top" + (unread(t.id) ? " unread" : "")), t.title),
  box("span", "end", time(lastAt(t.id))));
export function newTask(seatId) {
  if (seatId) S.drafts.set("new", {...(S.drafts.get("new") ?? {text: "", mode: ""}), to: seatId});
  show("new"); document.getElementById("chatText").focus({preventScroll: true});
}
const debrief = () => list(S.state?.queues?.review).map(x => rowBtn("flag-" + x.ref, "item task", () => show("task", {task: x.task, ref: x.ref}), false,
  box("span", "lead", icon("flag", "faint")), el("span", firstLine(x.text, 120) || taskRow(x.task)?.title || tr("task"), "top")));
const later = () => { const rows = debrief(); return rows.length ? [section(tr("debrief"), count(rows.length), ...rows)] : []; };
const addButton = () => mayDo("create") ? btn("add", tr("newTask"), () => newTask(), {i: "plus", quiet: true, cls: "icon-btn"}) : null;
const count = n => n ? el("span", num(n), "count") : null;

export function rail() {
  if (!S.state) return [];
  const needs = needItems(), notes = debrief();
  return [
    box("div", "rail-top",
      rowBtn("search", "field", () => show("search"), S.view === "search", icon("search"), el("span", tr("search")), keys("⌘K", "Ctrl K")),
      mayDo("create") ? rowBtn("new", "field plain", () => newTask(), S.view === "new", icon("compose"), el("span", tr("newTask")), keys("⌥N", "Alt N")) : null),
    box("div", "rail-body",
      needs.length ? section(tr("needsYou"), count(needs.length), ...needs.map(needRow)) : null,
      section(tr("agents"), null, ...list(S.state.seats).map(seatRow)),
      section(S.state.project?.name || tr("tasks"), addButton(), ...list(S.state.tasks).map(taskItem), list(S.state.tasks).length ? null : hint(tr("noTasks"))),
      notes.length ? section(tr("debrief"), count(notes.length), ...notes) : null),
    box("div", "rail-end", rowBtn("settings", "field plain", () => show("settings"), S.view === "settings", icon("settings"), el("span", tr("settings"))))];
}
const page = (title, rows, empty, extra) => box("div", "list-page", box("div", "page-top", el("h1", title), extra), rows.length ? rows : box("div", "blank", hint(empty)));
export const needsPage = () => page(tr("needsYou"), [...needItems().map(needRow), ...later()], tr("nothingNeeds"));
export const agentsPage = () => page(tr("agents"), list(S.state?.seats).map(seatRow), tr("noAgents"));
export const tasksPage = () => page(S.state?.project?.name || tr("tasks"), list(S.state?.tasks).map(taskItem), tr("noTasks"),
  box("span", "end", btn("search", tr("search"), () => show("search"), {i: "search", quiet: true, cls: "icon-btn"}), addButton()));
export function mobileNav() {
  return [["needs", "inbox", "needsYou"], ["agents", "bot", "agents"], ["tasks", "tasks", "tasks"], ["settings", "settings", "settings"]].map(([v, i, label]) =>
    rowBtn("go-" + v, "", () => show(v), S.view === v, box("span", "nav-icon", icon(i), v === "needs" ? count(needItems().length) : null), el("span", tr(label))));
}
