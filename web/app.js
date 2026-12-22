import {S, alone, seatBusy, $, tr, words, refusal, backend, lang, useLocale, num, ago, date, took, list, taskRow, strings, phone, narrow, keep, recall, unread} from "./state.mjs";
import {children} from "./dom.mjs";
import {links} from "./model.mjs";
import {el, box, btn, rowBtn, hint, icon, stageMark, avatar, spin, named, said, copyText} from "./bits.mjs";
import {api, onNet, invalidate, refresh, show, closeTab, stopRetry, dropStream, requireLogin} from "./net.mjs";
import {openForm, dismiss, saveDraft, showIssue, refreshReview} from "./forms.mjs";
import {rail, needsPage, agentsPage, tasksPage, mobileNav, newTask, isMac} from "./rail.mjs";
import {chatPage, terminalPage} from "./stream.mjs";
import {sideBar, sideBody, judgeDock, mountLineEdit, showPlace, widePage} from "./review.mjs";
import {checkPlan} from "./checks.mjs";
import {layout} from "./split.mjs";
import {renderComposer} from "./composer.mjs";
import {settingsPage, applyTheme} from "./settings.mjs";

let railOpen = recall("rail", true) !== false, searchTimer = null;
const toggleRail = () => { railOpen = !railOpen; keep("rail", railOpen); paint(); };

// --- places, so Back works in a browser, in an installed window and on a phone
let here = null, place = null, home = "tasks", depth = 0, deepest = 0, moving = false;
function track() {
  if (!S.auth || !S.view || S.loading && !S.state) return;
  const at = {view: S.view, task: S.task, side: phone.matches && S.sideOpen}, now = JSON.stringify(at);
  if (now === here) return;
  if (["needs", "agents", "tasks"].includes(at.view)) home = at.view;
  const closed = place?.side && !at.side && place.view === at.view && place.task === at.task; // closing the review is not a new place
  place = at;
  if (here === null || closed && !moving) history.replaceState({...at, depth}, "");
  else if (!moving) { deepest = ++depth; history.pushState({...at, depth}, ""); }
  here = now; moving = false;
}
window.addEventListener("popstate", ev => {
  const p = ev.state; if (!p?.view || !S.auth) return;
  if (S.edit) dismiss(true);
  depth = p.depth ?? 0; moving = true;
  if (p.view === "task" && S.state && !taskRow(p.task)) return show("tasks");
  show(p.view, p.view === "task" ? {task: p.task, ...(p.side ? {side: S.side} : {})} : {});
  if (phone.matches && !p.side) { S.sideOpen = false; paint(); }
});
const back = () => phone.matches ? show(home) : depth > 0 ? history.back() : show("new");

// --- centre
function tab(id) {
  const t = taskRow(id), title = t?.title || tr("task"), on = S.view === "task" && S.task === id;
  const n = box("div", "tab-pill" + (on ? " on" : ""), rowBtn("tab-" + id, "tab-name", () => show("task", {task: id}), on, t ? stageMark(t) : null, named(el("span", title), title), !on && unread(id) ? said(el("span", null, "dot new"), tr("unread")) : null),
    btn("untab-" + id, tr("closeTab", {title}), () => closeTab(id), {i: "close", quiet: true, cls: "tab-x"}));
  n.dataset.key = "pill-" + id; return n;
}
function bar() {
  const inTask = S.view === "task", t = taskRow(S.task);
  const modes = !inTask ? null : box("div", "segment modes", ...["chat", "terminal"].map(m => btn("mode-" + m, tr(m), () => { S.mode = m; if (alone()) S.wide = false; $("main").dataset.stick = "1"; invalidate(); }, {i: m, on: !alone() && S.mode === m})));
  if (modes) { modes.setAttribute("role", "group"); modes.setAttribute("aria-label", tr("viewAs")); }
  if (phone.matches) return !inTask && !["new", "search"].includes(S.view) ? [] : [btn("back", tr("back"), back, {i: "back", quiet: true, cls: "icon-btn"}),
    box("div", "two", el("strong", inTask ? t?.title || tr("task") : tr(S.view === "new" ? "newTask" : "search"), "top"), inTask && t ? el("span", tr("stage_" + t.stage), "sub") : null),
    inTask ? modes : null, inTask ? btn("side-open", tr("reviewTab"), () => { S.side = "review"; S.sideOpen = true; invalidate(); }, {i: "review", quiet: true, cls: "icon-btn"}) : null];
  return [railOpen ? null : btn("rail-open", tr("showRail"), toggleRail, {i: "panelLeft", quiet: true, cls: "icon-btn"}),
    box("nav", "tabs", ...S.tabs.map(tab), btn("tab-new", tr("newTask"), () => newTask(), {i: "plus", quiet: true, cls: "icon-btn"})), modes,
    inTask && !S.sideOpen ? btn("side-open", tr("showPanel"), () => { S.sideOpen = true; invalidate(); }, {i: "panelRight", quiet: true, cls: "icon-btn"}) : null].filter(Boolean);
}
function newPage() {
  const d = S.drafts.get("new"), seats = list(S.state?.seats).filter(s => s.name), now = seats.some(s => s.id === d?.to) ? d.to : seats[0]?.id;
  return box("div", "column hero", el("h1", tr("heroTitle")), el("p", tr("heroText", {project: S.state?.project?.name ?? ""}), "muted"),
    box("div", "agents-pick", ...seats.map(s => { const b = rowBtn("pick-" + s.id, "agent-pick", () => newTask(s.id), false, avatar(s.id), box("span", "two", el("span", s.name, "top"), el("span", tr({received: "stage_received", working: "stage_working"}[s.state] ?? s.state), "sub"))); b.setAttribute("aria-pressed", String(s.id === now)); return b; })), checkPlan(S.state?.project?.checks));
}
function searchPage() {
  const input = el("input", null, "", "q"); input.type = "search"; input.setAttribute("aria-label", tr("searchHint")); input.placeholder = tr("searchHint"); input.id = "searchText";
  input.value = S.query; input.autocomplete = "off";
  input.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { S.query = $("searchText").value.trim(); invalidate(); }, 250); });
  const r = S.results, hits = list(r?.hits), icons = {message: "chat", code: "terminal", terminal: "terminal", doc: "file", wiki: "book"};
  const open = h => h.task ? () => show("task", {task: h.task, ref: h.ref}) : h.source === "doc" && S.state?.tasks?.length ? () => { S.sideOpen = true; show("task", {task: S.task || S.tabs[0] || S.state.tasks[0].id, side: "docs", path: String(h.ref).replace(/:\d+$/, "")}); } : null;
  return box("div", "column search", box("div", "search-box", icon("search"), input), !S.query ? hint(tr("searchIdle")) : r?.failed ? hint(tr("readError")) : !r || r.q !== undefined && r.q !== S.query ? hint(tr("loading")) :
    !hits.length ? hint(tr("noHits")) : [hint(tr("hitCount", {shown: num(r.shown), total: num(r.total)})), ...hits.map((h, i) => {
      const go = open(h), inside = [icon(icons[h.source] ?? "file"), box("span", "two", el("span", h.text ?? "", "top"), el("span", strings(tr("source_" + h.source), h.task ? taskRow(h.task)?.title : h.ref), "sub")), h.at ? el("time", ago(h.at), "age") : null];
      return go ? rowBtn("hit" + i, "item hit", go, false, ...inside) : box("div", "item hit", ...inside);
    })]);
}
function page() {
  switch (S.view) {
    case "task": return !S.detail ? box("div", "blank", S.loading ? spin() : null, hint(tr(S.loading ? "loading" : "readError"))) : S.mode === "terminal" ? terminalPage() : chatPage();
    case "new": return newPage();
    case "needs": return needsPage();
    case "agents": return agentsPage();
    case "tasks": return tasksPage();
    case "search": return searchPage();
    case "settings": return settingsPage();
    default: return S.loading ? box("div", "blank", spin(), hint(tr("loading"))) : el("div");
  }
}
function status() {
  const l = links(navigator.onLine, S.connected, S.last), t = S.state?.terminal, busy = list(S.state?.seats).filter(seatBusy).length;
  const dot = {online: "good", offline: "bad", reconnecting: "work"}[l.status];
  return [box("span", "", el("span", null, "dot " + dot), el("span", tr(l.status))), l.status !== "online" && l.last ? el("span", tr("lastUpdate", {t: date(l.last)})) : null,
    t ? box("span", "", icon("terminal"), el("span", strings(backend(), tr(t.reachable ? "reachable" : "unreachable")), t.reachable ? "" : "bad")) : null,
    t ? box("span", "", icon("bot"), el("span", tr(busy === 1 ? "running_one" : "running", {n: num(busy)}))) : null,
    btn("reload-all", tr("refresh"), invalidate, {i: "refresh", quiet: true, cls: "icon-btn push"})].filter(Boolean);
}
function notice() {
  if (!S.auth) return [];
  if (!navigator.onLine) return [box("div", "banner", icon("offline"), el("span", S.last ? tr("offlineSince", {t: date(S.last)}) : tr("offline")))];
  if (S.error) return [box("div", "banner bad", icon("alert"), el("span", tr(S.error)), btn("retry-read", tr("retry"), invalidate, {cls: "small"}))];
  // Everything that keeps work from starting, before anybody presses a button.
  return list(S.state?.setup).map(({code, ...detail}, i) => {
    const n = box("div", "banner setup", icon("alert", "needs"), el("span", words(refusal(code, detail))),
      detail.fix ? btn("fix" + i, tr("copyFix"), ev => copyText(detail.fix, ev.currentTarget), {cls: "small"}) :
      code === "worktree_limit" && S.view !== "settings" ? btn("free-one", tr("showCopies"), () => show("settings"), {cls: "small"}) : null);
    n.dataset.key = "setup-" + code + i; return n;
  });
}
let paintedLang = "";
function paint() {
  const root = document.documentElement, main = $("main");
  root.lang = lang.now;
  if (paintedLang !== lang.now) {
    paintedLang = lang.now; $("skip").textContent = tr("skip");
    $("rail").setAttribute("aria-label", tr("navigate")); $("mobile").setAttribute("aria-label", tr("navigate")); $("side").setAttribute("aria-label", tr("panel"));
  }
  const inTask = S.view === "task", t = taskRow(S.task);
  document.title = inTask && t ? t.title + " · Murcott" : "Murcott";
  Object.assign(document.body.dataset, {view: S.auth ? S.view || "loading" : "login", side: inTask && S.sideOpen && S.auth ? "open" : "closed", rail: railOpen ? "open" : "closed", wide: String(S.wide), mode: S.mode});
  layout();
  const stick = main.dataset.stick === "1" || main.scrollHeight - main.scrollTop - main.clientHeight < 48, before = main.scrollTop;
  const active = document.activeElement, activeKey = active?.dataset?.key;
  children($("railTop"), [box("div", "brand", Object.assign(el("img"), {src: "./icon.svg", alt: ""}), el("strong", "Murcott")),
    btn("go-back", tr("back"), back, {i: "back", quiet: true, cls: "icon-btn", off: depth < 1}), btn("go-forward", tr("forward"), () => history.forward(), {i: "back", quiet: true, cls: "icon-btn flip", off: depth >= deepest}),
    btn("rail-close", tr("hideRail"), toggleRail, {i: "panelLeft", quiet: true, cls: "icon-btn"})]);
  children($("railBody"), S.auth ? rail() : []);
  children($("bar"), S.auth ? bar() : []);
  children($("notice"), notice());
  children($("page"), S.auth ? [page()] : []);
  children($("changes"), S.auth && inTask && S.wide ? [widePage()] : []);
  const side = S.auth && inTask && S.sideOpen;
  children($("sideBar"), side ? sideBar() : []); children($("sideBody"), side ? sideBody().flat().filter(Boolean) : []);
  const verdict = side ? judgeDock() : []; $("judgeDock").hidden = !verdict.length; children($("judgeDock"), verdict);
  children($("status"), S.auth ? status() : []); children($("mobile"), S.auth ? mobileNav() : []);
  renderComposer(); mountLineEdit(); refreshReview(); showPlace();
  if (activeKey && !active.isConnected && document.activeElement === document.body)
    [...document.querySelectorAll("[data-key]")].find(n => n.dataset.key === activeKey)?.focus({preventScroll: true});
  if (!alone()) main.scrollTop = inTask && S.detail && stick && !S.ref ? main.scrollHeight : before;
  if (inTask && S.detail) delete main.dataset.stick;
  latest(); track();
}
function latest() {
  const m = $("main"), away = S.view === "task" && !alone() && m.scrollHeight - m.scrollTop - m.clientHeight > 240;
  $("latest").hidden = !away;
  if (away) children($("latest"), [icon("down"), el("span", tr("latest"))]);
}
// The composer grows and shrinks; a reader at the end stays at the end.
let atEnd = true;
new ResizeObserver(() => { const m = $("main"); if (atEnd && S.view === "task" && !alone()) m.scrollTop = m.scrollHeight; }).observe($("main"));
$("main").addEventListener("scroll", () => { const m = $("main"); atEnd = m.scrollHeight - m.scrollTop - m.clientHeight < 48; }, {passive: true});
$("main").addEventListener("scroll", latest, {passive: true});
$("latest").onclick = () => { $("main").scrollTop = $("main").scrollHeight; };
function locate() {
  if (!S.ref) return;
  const n = [...$("page").querySelectorAll("[data-ref]")].find(n => n.dataset.ref === S.ref);
  if (!n) { if (!S.loading) S.ref = null; return; }
  n.scrollIntoView({block: "center"}); n.focus({preventScroll: true}); S.ref = null; latest();
}
onNet({paint, settled: locate, signIn(message) {
  if (S.edit?.op !== "login") { if (S.edit) { saveDraft(); dismiss(true); } paint(); openForm("login"); }
  showIssue(message);
}});

// --- keyboard and window
const typing = n => n instanceof Element && n.matches("input, textarea, select");
document.addEventListener("keydown", ev => {
  if (S.edit || !S.auth || ev.isComposing) return;
  const main = isMac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
  if (main && !ev.altKey && !ev.shiftKey && ev.code === "KeyK") { ev.preventDefault(); show("search"); $("searchText")?.focus(); }
  else if (ev.altKey && !ev.metaKey && !ev.ctrlKey && ev.code === "KeyN") { ev.preventDefault(); newTask(); }
  else if (ev.key === "Escape") {
    if (alone()) { S.wide = false; paint(); }
    else if (narrow.matches && S.sideOpen) { S.sideOpen = false; paint(); }
    else if (typing(ev.target)) ev.target.blur();
    else if (S.wide) { S.wide = false; paint(); }
  }
});
setInterval(() => {
  if (document.hidden || !S.auth) return;
  for (const n of document.querySelectorAll("[data-since]")) n.textContent = tr("workingFor", {t: took(Date.now() - Number(n.dataset.since))});
  for (const n of document.querySelectorAll("[data-until]")) n.textContent = tr("expiresIn", {t: took(Date.parse(n.dataset.until) - Date.now())});
}, 1000);
setInterval(() => { if (!document.hidden && S.auth && !document.getSelection()?.toString()) paint(); }, 30000);
phone.addEventListener("change", () => { if (!phone.matches && ["needs", "agents", "tasks"].includes(S.view)) S.view = ""; invalidate(); });
window.addEventListener("languagechange", () => { if (lang.setting === "system") { useLocale("system"); paint(); } });
window.addEventListener("focus", () => { if (S.auth && navigator.onLine) refresh(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.auth && navigator.onLine) refresh(); });
window.addEventListener("offline", () => { stopRetry(); S.epoch++; dropStream(); S.loading = false; paint(); });
window.addEventListener("online", invalidate);
window.addEventListener("pageshow", ev => { if (ev.persisted && S.auth) invalidate(); });

applyTheme();
const fragment = new URLSearchParams(location.hash.slice(1));
if (!fragment.has("code")) { paint(); refresh(); }
else {
  const code = fragment.get("code");
  history.replaceState(null, "", location.pathname + location.search);
  S.auth = false; paint();
  api("/ui/login", {code}).then(() => { S.auth = true; invalidate(); }, err => requireLogin([400, 401, 403].includes(err.status) ? "expired" : "readError"));
}
