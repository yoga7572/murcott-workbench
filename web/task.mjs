// The head of a task: its title, and the one thing it waits for.
import {S, tr, count, taskRow, dispatches, seatName, flagged} from "./state.mjs";
import {el, box, btn, rowBtn, avatar, spin, said, named} from "./bits.mjs";
import {waits, step, goTo} from "./rail.mjs";
import {paint, invalidate} from "./net.mjs";

export const TABS = [["changes", "review", "changes"], ["review", "rule", "reviewTab"], ["task", "tasks", "task"], ["terminal", "terminal", "terminal"], ["record", "list", "record"]];
export function openSide(tab) { S.side = tab; S.sideOpen = true; invalidate(); }
export const closeSide = () => { S.sideOpen = false; paint(); };
export function tabButton([v, i, label], cls, withIcon) {
  const b = btn("side-" + v, tr(label), () => openSide(v), {...(withIcon ? {i} : {}), cls, ...(withIcon ? {} : {on: S.side === v})});
  if (v === "record" && flagged(S.task)) said(b, tr("unread")).append(el("span", null, "dot new"));
  return b;
}
// "Waiting for you: accept or return round 2 (1 more)", or where it stands.
export function waitLine() {
  const t = taskRow(S.task); if (!t) return null;
  const all = waits(t), [x] = all;
  if (!x) return box("span", "wait-line live", t.stage === "working" ? spin() : null, el("span", tr("stage_" + t.stage)));
  const more = all.length > 1 ? count("waitMore", all.length - 1) : "";
  return rowBtn("wait-line", "wait-line", () => goTo(x), false, el("span", null, "dot"), el("span", tr("waitFor", {step: step(x, "next")}) + more));
}
export function taskTop() {
  const t = taskRow(S.task), seats = [...new Set(dispatches().map(d => d.seat))].filter(seatName);
  const faces = seats.length ? named(box("span", "faces", ...seats.map(id => avatar(id))), tr("facesOf", {seats: seats.map(seatName).join(tr("comma"))})) : null;
  faces?.setAttribute("role", "img");
  return [box("div", "two", named(el("h1", t?.title ?? tr("task")), t?.title ?? tr("task")), waitLine()), faces];
}
