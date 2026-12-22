// Where the owner writes. The form is part of the page, so repainting never touches the words.
import {S, alone, $, tr, words, dispatches, dispatchCard, seatName, mayDo, list, key, mainPlace} from "./state.mjs";
import {el, avatar, icon} from "./bits.mjs";
import {children} from "./dom.mjs";
import {chatShortcut} from "./model.mjs";
import {taskURL, show} from "./net.mjs";
import {inlineWrite, canWrite} from "./forms.mjs";
import {isMac} from "./rail.mjs";

const place = () => S.view === "new" ? "new" : key("chat", S.task);
const draft = () => S.drafts.get(place()) ?? {text: "", to: undefined, mode: "", acceptance: ""};
const runs = id => dispatches().findLast(d => d.seat === id && (["opened", "sent", "ended"].includes(d.stage) || ["working", "waiting", "idle"].includes(S.acts.get(d.id)?.state)));
const reach = () => S.view === "new" ? list(S.state?.seats).filter(s => s.name).map(s => s.id) : list(S.detail?.composer?.to).filter(seatName);
function to(d) {
  const all = reach();
  if (d.to !== undefined && (d.to === "" && S.view !== "new" || all.includes(d.to))) return d.to;
  if (S.view === "new") return all[0] ?? "";
  const now = dispatchCard()?.seat;
  return now && all.includes(now) && runs(now) ? now : "";
}
const mode = d => { const m = list(S.detail?.composer?.modes); return m.includes(d.mode) ? d.mode : m.includes("main") ? "main" : m[0] ?? ""; };
let shown = null, composing = false, guard = false, more = false;

function choices(select, options, value) {
  const have = [...select.options];
  if (have.length !== options.length || options.some(([v, l], i) => have[i].value !== v || have[i].textContent !== l))
    select.replaceChildren(...options.map(([v, l]) => { const o = el("option", l); o.value = v; return o; }));
  if (select.value !== value) select.value = value;
}
function grow() {
  const t = $("chatText"); t.style.height = "auto"; t.style.height = Math.min(220, t.scrollHeight) + "px";
}
export function renderComposer() {
  const fresh = S.view === "new", open = S.auth && (fresh ? mayDo("create") : S.view === "task" && S.detail && mayDo("say")) && !alone();
  $("dock").hidden = !open;
  if (!open) return;
  const k = place(), d = draft(), w = S.inline.get(k), text = $("chatText"), target = to(d), stop = !!w?.busy || !!w?.retry;
  if (shown !== k) { shown = k; text.value = d.text; $("acceptText").value = d.acceptance ?? ""; more = Boolean(d.acceptance); grow(); }
  text.placeholder = tr(fresh ? "placeholderNew" : "placeholder"); text.setAttribute("aria-label", text.placeholder);
  choices($("chatTo"), [...(fresh ? [] : [["", tr("noteOnly")]]), ...reach().map(id => [id, seatName(id)])], target);
  $("chatTo").setAttribute("aria-label", tr("agent"));
  children($("chatFace"), [target ? avatar(target) : icon("packet")]);
  $("modePick").hidden = fresh || list(S.detail?.composer?.modes).length < 2;
  $("chatMode").setAttribute("aria-label", tr("mode"));
  if (!fresh) choices($("chatMode"), list(S.detail?.composer?.modes).map(m => [m, tr(m)]), mode(d));
  $("acceptToggle").hidden = !fresh; children($("acceptToggle"), [icon(more ? "chevron" : "plus"), el("span", tr(more ? "acceptance" : "acceptanceAdd"))]); $("acceptToggle").setAttribute("aria-expanded", String(more));
  $("acceptRow").hidden = !fresh || !more; $("acceptLabel").textContent = tr("acceptance"); $("acceptText").placeholder = tr("acceptanceHint");
  text.readOnly = $("acceptText").readOnly = stop; $("chatTo").disabled = $("chatMode").disabled = stop;
  const label = tr(w?.busy ? "busy" : w?.retry ? "retry" : fresh ? "start" : "send");
  $("chatSend").setAttribute("aria-label", label); $("chatSend").title = label;
  children($("chatSend"), [icon("up"), w?.retry && !w.busy ? el("span", label) : null]);
  $("chatSend").disabled = !canWrite() || !!w?.busy || !w?.retry && (!text.value.trim() || fresh && !target);
  $("chatSend").classList.toggle("go", mainPlace() === null);
  $("chatKeys").textContent = isMac ? "⌘↵" : "Ctrl ↵";
  $("chatIssue").textContent = w?.issue ? words(w.issue) : "";
  const run = target && !fresh ? runs(target) : null, state = run && S.acts.get(run.id)?.state;
  $("chatWill").textContent = !navigator.onLine ? tr("willOffline") : fresh ? target ? tr("willStart", {seat: seatName(target)}) : tr("noAgents") :
    mode(d) === "aside" ? tr("willAside") : !target ? tr("willNote") : !run ? tr("willRecord", {seat: seatName(target)}) : tr(state === "working" ? "willQueue" : "willType", {seat: seatName(target)});
}
function sync() {
  if (!shown) return;
  S.drafts.set(shown, {text: $("chatText").value, to: $("chatTo").value, mode: $("chatMode").value, acceptance: $("acceptText").value});
  if (S.inline.get(shown)?.issue && !S.inline.get(shown).retry) S.inline.delete(shown);
  renderComposer();
}
const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/; // a terminal would act on these
function submit() {
  if (composing || guard || $("chatSend").disabled || $("dock").hidden) return;
  sync();
  const k = place(), d = draft(), w = S.inline.get(k), fresh = S.view === "new";
  if (!w?.retry && (fresh || to(d) && mode(d) !== "aside") && control.test(d.text + (d.acceptance ?? ""))) { S.inline.set(k, {issue: "badChars"}); return renderComposer(); }
  const clear = () => { S.drafts.set(k, {...d, text: "", acceptance: ""}); if (shown === k) shown = null; };
  if (!fresh) {
    $("main").dataset.stick = "1";
    return void inlineWrite(k, taskURL(S.task) + "/say", {text: d.text, to: to(d) || null, mode: mode(d)}, {clear});
  }
  inlineWrite(k, "/ui/start", {text: d.text, seat: to(d), ...(d.acceptance?.trim() ? {acceptance: d.acceptance} : {})}, {clear, done: r => {
    if (!r.task) { S.view = ""; return; } // the refresh opens the newest place that needs a look
    if (S.view === "new") show("task", {task: r.task});
  }});
}
$("chatText").addEventListener("input", () => { grow(); sync(); });
$("acceptText").addEventListener("input", sync);
$("chatTo").onchange = $("chatMode").onchange = sync;
$("acceptToggle").onclick = () => { more = !more; renderComposer(); if (more) $("acceptText").focus(); };
for (const id of ["chatText", "acceptText"]) {
  $(id).addEventListener("compositionstart", () => { composing = true; });
  $(id).addEventListener("compositionend", () => { composing = false; guard = true; setTimeout(() => { guard = false; }, 0); sync(); });
  $(id).addEventListener("keydown", e => { if (chatShortcut(e, composing || guard)) { e.preventDefault(); submit(); } });
}
$("composer").onsubmit = ev => { ev.preventDefault(); submit(); };
