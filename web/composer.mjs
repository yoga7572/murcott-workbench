// Where the owner writes. The form is part of the page, so repainting never touches the words.
// Only a seat chosen from the menu starts work. The characters "@Codex" typed by hand are words.
import {S, $, tr, num, words, taskRow, seat, seatWork, seatName, seatBusy, candidates, mayDo, list, key, mainPlace} from "./state.mjs";
import {el, box, btn, rowBtn, avatar, icon} from "./bits.mjs";
import {children} from "./dom.mjs";
import {chatShortcut} from "./model.mjs";
import {taskURL, show} from "./net.mjs";
import {inlineWrite, canWrite} from "./forms.mjs";
import {isMac} from "./rail.mjs";

const fresh = () => S.view === "new";
const place = () => fresh() ? "new" : key("chat", S.task);
const draft = () => S.drafts.get(place()) ?? {text: "", to: "", mode: "", acceptance: ""};
const put = change => S.drafts.set(place(), {...draft(), ...change});
const mode = d => { const m = list(S.detail?.composer?.modes); return fresh() ? "main" : m.includes(d.mode) ? d.mode : m.includes("main") ? "main" : m[0] ?? ""; };
// What naming each seat would do now. In a task the host says it; a new task is open to every seat.
const mentions = () => fresh() ? list(S.state?.seats).map(s => ({seat: s.id, does: "dev", gen: 1})) : mayDo("dispatch") ? list(S.detail?.composer?.at).filter(m => seatName(m.seat)) : [];
export const mentionOf = id => mentions().find(m => m.seat === id);
const named = d => mode(d) === "aside" ? null : d.to ? mentionOf(d.to) ?? null : null;
const judged = m => candidates().some(c => c.gen === m.gen && c.receipt && !c.verdict);

let shown = null, composing = false, guard = false, more = false;
let menu = null; // {from, query, at}: open, with where its "@" stands (null: opened by the button)

// One line under a seat's name, from what it is doing and what the host allows.
function about(m) {
  const vars = {n: num(m.gen), by: seatName(m.by) || tr("someAgent")};
  if (!m.does) return tr("at_" + m.why, vars);
  if (m.does === "review") return tr("at_review", vars);
  if (m.does === "say") return tr(m.target ? "at_sayReview" : judged(m) ? "at_sayAuthor" : "at_say", vars);
  const s = seat(m.seat), w = seatWork(m.seat), title = taskRow(w?.task)?.title;
  if (w && w.task !== S.task || w && fresh()) {
    if (w.card.waiting === "answer" || S.acts.get(w.card.id)?.state === "waiting") return tr("at_asking");
    if (s && seatBusy(s) && title) return tr("at_busy", {title});
  }
  return tr("at_free");
}
const options = () => { const q = (menu?.query ?? "").toLowerCase(); const first = m => [seatName(m.seat), m.seat].some(x => x.toLowerCase().startsWith(q)); // "cod" is Codex before it is Claude Code
  const all = mentions().filter(m => !q || seatName(m.seat).toLowerCase().includes(q) || m.seat.toLowerCase().includes(q)); return [...all.filter(first), ...all.filter(m => !first(m))]; };
function renderMenu() {
  const rows = menu ? options() : [], open = rows.length > 0, field = $("chatText");
  if (open && !rows[menu.at]?.does) menu.at = Math.max(0, rows.findIndex(m => m.does));
  $("atMenu").hidden = !open; $("atMenu").setAttribute("aria-label", tr("pickSeat"));
  for (const n of [field, $("atButton")]) n.setAttribute("aria-expanded", String(open));
  children($("atMenu"), !open ? [] : [el("p", tr("pickSeatTitle"), "pop-title"), ...rows.map((m, i) => {
    const n = rowBtn("at-" + m.seat, "item" + (i === menu.at && m.does ? " chosen" : ""), () => m.does && nameSeat(m.seat), false, avatar(m.seat), box("span", "two", el("span", seatName(m.seat), "top"), el("span", about(m), "sub")));
    n.id = "at-" + i; n.tabIndex = -1; n.setAttribute("role", "option"); n.setAttribute("aria-selected", String(i === menu.at && !!m.does)); if (!m.does) n.setAttribute("aria-disabled", "true"); return n;
  })]);
  if (open && rows[menu.at]?.does) field.setAttribute("aria-activedescendant", "at-" + menu.at); else field.removeAttribute("aria-activedescendant");
}
// An "@" counts at the start of a word, so an address such as a@b.c does not open the menu.
function readMenu() {
  const field = $("chatText"), end = field.selectionStart ?? field.value.length, m = /(^|[^A-Za-z0-9._-])@([^\s@]{0,30})$/.exec(field.value.slice(0, end));
  if (!m || mode(draft()) === "aside") { menu = null; return; }
  const from = end - m[2].length - 1;
  if (menu?.closed === from) return;
  menu = {from, query: m[2], at: menu?.query === m[2] ? menu.at : 0};
}
const closeMenu = () => { menu = null; renderMenu(); };
export function nameSeat(id) {
  if (!mentionOf(id)?.does || locked()) return;
  const d = draft(), field = $("chatText");
  let text = shown === place() ? field.value : d.text;
  if (menu && menu.from !== null) text = text.slice(0, menu.from) + text.slice(menu.from + 1 + menu.query.length);
  put({text, to: id, mode: "main"}); menu = null; field.value = text;
  renderComposer(); field.focus({preventScroll: true});
}
const locked = () => { const w = S.inline.get(place()); return !!w?.busy || !!w?.retry; };

function grow() { const t = $("chatText"); t.style.height = "auto"; t.style.height = Math.min(220, t.scrollHeight) + "px"; }
const say = (i, ...nodes) => box("p", "", icon(i), box("span", "", ...nodes));
const checks = () => {
  const plan = S.state?.project?.checks, commands = list(plan?.commands);
  return commands.length ? say("terminal", tr(plan.auto !== false ? "planAuto" : "planManual"), " ", ...commands.flatMap(c => [el("code", c), " "])) : null;
};
// Where the words go when Send is pressed. Always said, and never cut.
function will(d, m) {
  if (!navigator.onLine) return [say("offline", tr("willOffline"))];
  if (mode(d) === "aside") return [say("chat", tr("willAside"))];
  if (d.to && !m) return [say("alert", tr("willUnknown"))];
  if (!m) return [say("chat", tr(!fresh() ? "willNote" : mentions().length ? "willTask" : "noAgents"))];
  const name = seatName(m.seat), n = num(m.gen);
  if (!m.does) return [say("alert", name, tr("colon"), about(m))];
  if (m.does === "say") return [say("chat", tr(S.acts.get(seatWork(m.seat)?.card.id)?.state === "working" ? "willQueue" : "willType", {seat: name}))];
  if (m.does === "review") return [say("send", tr("willReview", {seat: name, n})), say("terminal", tr("willReviewChecks"))];
  return [say("send", tr("willStart", {seat: name})), checks()];
}
export function renderComposer() {
  const f = fresh(), open = S.auth && (f ? mayDo("create") : S.view === "task" && S.detail && mayDo("say"));
  $("dock").hidden = !open;
  if (!open) { menu = null; return; }
  const k = place(), d = draft(), w = S.inline.get(k), text = $("chatText"), m = named(d), stop = locked(), aside = mode(d) === "aside";
  if (shown !== k) { shown = k; menu = null; text.value = d.text; $("acceptText").value = d.acceptance ?? ""; more = Boolean(d.acceptance); grow(); }
  text.placeholder = tr(f ? "placeholderNew" : "placeholder"); text.setAttribute("aria-label", text.placeholder);
  text.setAttribute("aria-autocomplete", "list"); text.setAttribute("aria-controls", "atMenu");
  $("chips").hidden = !d.to || aside;
  children($("chips"), d.to && !aside ? [box("span", "chip", avatar(d.to), el("span", "@" + (seatName(d.to) || tr("someAgent"))), btn("chip-x", tr("dropSeat"), () => { put({to: ""}); renderComposer(); text.focus({preventScroll: true}); }, {i: "close", quiet: true, cls: "icon-btn", off: stop}))] : []);
  $("atButton").setAttribute("aria-label", tr("pickSeat")); $("atButton").title = tr("pickSeat"); children($("atButton"), [icon("at")]);
  $("atButton").disabled = stop || aside || !mentions().length;
  $("modePick").hidden = f || list(S.detail?.composer?.modes).length < 2; $("modePick").setAttribute("aria-label", tr("mode"));
  children($("modePick"), f ? [] : list(S.detail?.composer?.modes).map(v => btn("mode-" + v, tr(v), () => { put({mode: v, ...(v === "aside" ? {to: ""} : {})}); menu = null; renderComposer(); }, {on: mode(d) === v, off: stop})));
  $("acceptToggle").hidden = !f; children($("acceptToggle"), [icon(more ? "chevron" : "plus"), el("span", tr(more ? "acceptance" : "acceptanceAdd"))]); $("acceptToggle").setAttribute("aria-expanded", String(more));
  $("acceptRow").hidden = !f || !more; $("acceptLabel").textContent = tr("acceptance"); $("acceptText").placeholder = tr("acceptanceHint");
  text.readOnly = $("acceptText").readOnly = stop;
  const label = tr(w?.busy ? "busy" : w?.retry ? "retry" : f ? m ? "start" : "createTask" : "send");
  $("chatSend").setAttribute("aria-label", label); $("chatSend").title = label;
  children($("chatSend"), [icon("up"), w?.retry && !w.busy ? el("span", label) : null]);
  $("chatSend").disabled = !canWrite() || !!w?.busy || !w?.retry && (!text.value.trim() || !!d.to && !m?.does);
  $("chatSend").classList.toggle("go", mainPlace() === null);
  $("chatKeys").textContent = isMac ? "⌘↵" : "Ctrl ↵";
  $("chatIssue").textContent = w?.issue ? words(w.issue) : "";
  children($("chatWill"), will(d, m).filter(Boolean));
  renderMenu();
}
function sync() {
  if (!shown) return;
  put({text: $("chatText").value, acceptance: $("acceptText").value});
  if (S.inline.get(shown)?.issue && !S.inline.get(shown).retry) S.inline.delete(shown);
  renderComposer();
}
const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/; // a terminal would act on these
function submit() {
  if (composing || guard || $("chatSend").disabled || $("dock").hidden) return;
  sync();
  const k = place(), d = draft(), w = S.inline.get(k), m = named(d), text = d.text;
  if (!w?.retry && m && control.test(text + (d.acceptance ?? ""))) { S.inline.set(k, {issue: "badChars"}); return renderComposer(); }
  // The seat is let go as well: the next words start nothing unless a seat is chosen again.
  const clear = () => { S.drafts.set(k, {...d, text: "", acceptance: "", to: ""}); if (shown === k) shown = null; };
  if (!fresh()) {
    $("main").dataset.stick = "1"; menu = null;
    const [path, body] = m?.does === "dev" ? ["/dispatch", {seat: m.seat, role: "dev", start: true, text}] :
      m?.does === "review" ? ["/dispatch", {seat: m.seat, role: "review", target: m.target, start: true, text}] : ["/say", {text, to: m?.seat ?? null, mode: mode(d)}];
    return void inlineWrite(k, taskURL(S.task) + path, body, {clear});
  }
  const rest = d.acceptance?.trim() ? {acceptance: d.acceptance} : {};
  inlineWrite(k, m ? "/ui/start" : "/ui/tasks", {text, ...(m ? {seat: m.seat} : {}), ...rest}, {clear, done: r => {
    if (!r.task) { S.view = ""; return; } // the refresh opens the newest place that needs a look
    if (S.view === "new") show("task", {task: r.task});
  }});
}
function steer(e) {
  if (!menu || $("atMenu").hidden || composing || e.isComposing || e.keyCode === 229) return false;
  const rows = options(), step = by => { let i = menu.at; do i = (i + by + rows.length) % rows.length; while (!rows[i].does && i !== menu.at); menu.at = i; renderMenu(); $("at-" + i)?.scrollIntoView({block: "nearest"}); };
  if (e.key === "ArrowDown") step(1); else if (e.key === "ArrowUp") step(-1);
  else if (e.key === "Escape") { const from = menu.from; closeMenu(); if (from !== null) menu = {closed: from, query: "\0", at: 0, from}; }
  else if ((e.key === "Enter" || e.key === "Tab") && !e.metaKey && !e.ctrlKey && !e.shiftKey && rows[menu.at]?.does) nameSeat(rows[menu.at].seat);
  else return false;
  e.preventDefault(); e.stopPropagation(); return true;
}
$("chatText").addEventListener("input", () => { grow(); put({text: $("chatText").value}); readMenu(); sync(); });
$("acceptText").addEventListener("input", sync);
$("atButton").onclick = () => { menu = menu && !$("atMenu").hidden ? null : {from: null, query: "", at: 0}; renderMenu(); $("chatText").focus({preventScroll: true}); };
$("chatText").addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== $("chatText") && !$("atMenu").contains(document.activeElement)) closeMenu(); }, 150));
// A press in the menu leaves the caret in the words.
$("atMenu").addEventListener("mousedown", ev => ev.preventDefault());
$("acceptToggle").onclick = () => { more = !more; renderComposer(); if (more) $("acceptText").focus(); };
for (const id of ["chatText", "acceptText"]) {
  $(id).addEventListener("compositionstart", () => { composing = true; });
  $(id).addEventListener("compositionend", () => { composing = false; guard = true; setTimeout(() => { guard = false; }, 0); if (id === "chatText") { put({text: $(id).value}); readMenu(); } sync(); });
  $(id).addEventListener("keydown", e => {
    if (id === "chatText" && steer(e)) return;
    if (chatShortcut(e, composing || guard)) { e.preventDefault(); submit(); }
  });
}
$("composer").onsubmit = ev => { ev.preventDefault(); submit(); };
