// Chat and changes side by side: how much each gets, by pointer or by key, remembered on this device.
import {S, $, tr, num, keep, recall, narrow} from "./state.mjs";
import {ROOM, share} from "./model.mjs";
import {paint} from "./net.mjs";

const HALF = .48;
let wanted = Number(recall("split", HALF)) || HALF;
const width = () => $("work").clientWidth;
// Opening the panel takes its width from the same row. On a narrow window it lies on top instead.
export const roomBeside = () => !narrow.matches && width() - (S.sideOpen ? 0 : 380) >= ROOM.chat + ROOM.changes;
function apply() {
  const w = width(), r = share(wanted, w), d = $("divide"), pc = v => String(Math.round(v * 100));
  $("work").style.setProperty("--chat", Math.round(r * w) + "px");
  d.setAttribute("aria-valuenow", pc(r)); d.setAttribute("aria-valuemin", pc(share(0, w))); d.setAttribute("aria-valuemax", pc(share(1, w)));
  d.setAttribute("aria-valuetext", tr("chatShare", {n: num(Math.round(r * 100))}));
}
export function layout() {
  const open = S.view === "task" && S.wide;
  S.split = open && width() >= ROOM.chat + ROOM.changes;
  $("talk").hidden = open && !S.split; $("changes").hidden = !open; $("divide").hidden = !S.split;
  $("work").classList.toggle("split", S.split);
  $("divide").setAttribute("aria-label", tr("resize")); $("changes").setAttribute("aria-label", tr("changes"));
  if (S.split) apply();
}
function set(r) { wanted = share(r, width()); keep("split", wanted); apply(); }
const divide = $("divide");
divide.addEventListener("pointerdown", ev => {
  if (ev.button) return;
  divide.setPointerCapture(ev.pointerId); divide.classList.add("held"); ev.preventDefault(); divide.focus({preventScroll: true});
});
divide.addEventListener("pointermove", ev => { if (divide.hasPointerCapture(ev.pointerId)) set((ev.clientX - $("work").getBoundingClientRect().left) / width()); });
divide.addEventListener("lostpointercapture", () => divide.classList.remove("held"));
divide.addEventListener("dblclick", () => set(HALF));
divide.addEventListener("keydown", ev => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const step = ev.shiftKey ? .1 : .02, now = share(wanted, width());
  const to = {ArrowLeft: now - step, ArrowRight: now + step, Home: 0, End: 1, Enter: HALF}[ev.key];
  if (to !== undefined) { ev.preventDefault(); set(to); }
});
new ResizeObserver(() => {
  if (S.view !== "task" || !S.wide) return;
  if (S.split !== width() >= ROOM.chat + ROOM.changes) paint(); else if (S.split) apply();
}).observe($("work"));
