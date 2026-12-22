// How wide the panel is, by pointer or by key, remembered on this device. The changes have their own width.
import {S, $, tr, num, keep, recall, narrow} from "./state.mjs";
import {ROOM, sideWidth} from "./model.mjs";
import {paint} from "./net.mjs";

const USUAL = {side: 380, changes: 560};
const saved = recall("widths", {}), wanted = {};
for (const k in USUAL) wanted[k] = Number(saved?.[k]) || USUAL[k];
const kind = () => S.side === "changes" ? "changes" : "side";
const room = () => $("shell").clientWidth - $("rail").clientWidth;
const now = () => sideWidth(S.max ? ROOM.most : wanted[kind()], room());
export function layout() {
  const g = $("grip"), w = now();
  g.hidden = narrow.matches; g.setAttribute("aria-label", tr("resize"));
  document.documentElement.style.setProperty("--w", w + "px");
  g.setAttribute("aria-valuenow", String(w)); g.setAttribute("aria-valuemin", String(ROOM.side)); g.setAttribute("aria-valuemax", String(sideWidth(ROOM.most, room())));
  g.setAttribute("aria-valuetext", tr("sideWide", {n: num(w)}));
}
function set(w) { S.max = false; wanted[kind()] = sideWidth(w, room()); keep("widths", wanted); layout(); }
export function toggleMax() { S.max = !S.max; paint(); }
const grip = $("grip");
grip.addEventListener("pointerdown", ev => {
  if (ev.button) return;
  grip.setPointerCapture(ev.pointerId); grip.classList.add("held"); ev.preventDefault(); grip.focus({preventScroll: true});
});
grip.addEventListener("pointermove", ev => { if (grip.hasPointerCapture(ev.pointerId)) set($("shell").getBoundingClientRect().right - ev.clientX); });
grip.addEventListener("lostpointercapture", () => { grip.classList.remove("held"); paint(); });
grip.addEventListener("dblclick", () => { set(USUAL[kind()]); paint(); });
grip.addEventListener("keydown", ev => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const step = ev.shiftKey ? 80 : 16;
  const to = {ArrowLeft: now() + step, ArrowRight: now() - step, Home: 0, End: ROOM.most, Enter: USUAL[kind()]}[ev.key];
  if (to !== undefined) { ev.preventDefault(); set(to); paint(); }
});
new ResizeObserver(layout).observe($("shell"));
