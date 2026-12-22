// The right side: what to check before deciding, the task itself, and the project's notes.
import {S, $, tr, words, who, num, count, clock, date, strings, present, narrow, cards, candidates, dispatches, candidate, mayDo, can, list, shortSHA, key, docked, earlier} from "./state.mjs";
import {el, join, box, btn, rowBtn, hint, icon, avatar, name, prose, stats, pathName, copyText, said} from "./bits.mjs";
import {counterReview, diffAnchor} from "./model.mjs";
import {show, sliceDiff, taskURL, paint, invalidate} from "./net.mjs";
import {inlineWrite, judgeButtons, counterRow, openForm, canWrite} from "./forms.mjs";
import {dispatchState, dispatchButtons} from "./stream.mjs";
import {checkPanel} from "./checks.mjs";

const part = (title, extra, ...nodes) => box("section", "part", box("div", "part-top", el("h2", title), extra), ...nodes);
const lineKey = (task, cand, anchor) => key("line", task, cand, anchor.path, anchor.line);
// Chosen from a list beside the code (`keepOpen`), the file is also brought into view.
function openFile(index, keepOpen = false) {
  S.jump = keepOpen && S.wide ? {file: index} : null;
  if (S.wide && narrow.matches) S.sideOpen = false; // the panel would lie over the code
  if (index === S.fileIndex && S.diff?.index === index) { S.fileOpen = keepOpen || !S.fileOpen; return paint(); }
  S.fileIndex = index; S.fileOpen = true; S.cursors = [[0, -1]]; S.lineEdit = null; sliceDiff(); paint();
}
// The line's own characters, cut where a colour begins or ends.
function code(r) {
  const n = el("span"), marks = list(r.m); let at = 0;
  n.source = r.t + "\0" + marks.join();
  for (const [from, to, kind] of marks) { if (from > at) n.append(r.t.slice(at, from)); n.append(el("span", r.t.slice(from, to), "h" + kind)); at = to; }
  n.append(r.t.slice(at)); return n;
}
function noteRow(r, fresh) {
  const closed = r.open === false; // anything else still counts against the change
  const card = box("div", "note" + (closed ? " closed" : "") + (fresh ? " new" : ""), icon(closed ? "done" : "counter", closed ? "good" : "needs"),
    box("div", "", box("p", "small", el("strong", tr(fresh ? "new" : closed ? "resolved" : "unresolved")), el("span", strings(who(r.by), tr("lineNumber", {n: num(r.line)})))), el("p", r.text)));
  card.tabIndex = -1; card.dataset.note = r.id;
  const cell = join(el("td"), card); cell.colSpan = 4;
  const row = box("tr", "note-row", cell); row.dataset.key = "note-" + r.id; return row;
}
function table(c, file, page) {
  const body = el("tbody"), headRow = el("tr"), fresh = S.fresh.get(key(S.task, c.cand)) || [];
  const notes = Map.groupBy(counterReview(cards(), c).rows.filter(r => r.path === file.path && r.line != null), r => r.line);
  for (const label of ["oldLine", "newLine", "change", "text"]) { const th = join(el("th"), el("span", tr(label), "sr-only")); th.scope = "col"; headRow.append(th); }
  for (const r of page.rows) {
    if (r.header !== undefined) { const cell = el("td", r.header); cell.colSpan = 4; body.append(box("tr", "hunk", cell)); continue; }
    const anchor = diffAnchor(file.path, r), k = anchor && lineKey(S.task, c.cand, anchor), selectable = anchor && can(c, "counter");
    const write = () => { S.lineEdit = {...anchor, key: k, task: S.task, cand: c.cand, card: c.id}; paint(); $("lineText")?.focus({preventScroll: true}); };
    let line = r.n == null ? null : el("span", String(r.n));
    if (selectable) { line = rowBtn("comment-" + k, "line", write, false, line, icon("plus")); line.setAttribute("aria-label", tr("commentLine", {n: num(r.n)})); line.title = tr("commentLine", {n: num(r.n)}); }
    body.append(box("tr", (r.k === "+" ? "add" : r.k === "-" ? "del" : "") + (selectable ? " selectable" : ""),
      el("td", r.o == null ? "" : String(r.o)), join(el("td"), line), el("td", r.k), join(el("td"), code(r))));
    if (anchor) for (const x of notes.get(r.n) ?? []) body.append(noteRow(x, fresh.includes(x.id)));
    if (selectable && S.lineEdit?.key === k) {
      const host = el("td", null, "line-host", "host-" + k); host.id = "lineHost"; host.dataset.island = ""; host.colSpan = 4;
      const tr2 = box("tr", "line-entry", host); tr2.dataset.key = "entry-" + k; body.append(tr2);
    }
  }
  const n = box("div", "diff", box("table", "", box("thead", "", headRow), body)); n.tabIndex = 0;
  n.setAttribute("role", "region"); n.setAttribute("aria-label", file.path); return n;
}
function filePart(c) {
  const d = S.diff, {file, page} = d;
  if (file.binary) return hint(tr("binary"));
  return box("div", "file-body", file.truncated ? hint(tr("truncated")) : null, page.rows.length ? table(c, file, page) : hint(tr("noLines")),
    S.cursors.length > 1 || page.next ? box("div", "pager",
      btn("prev", tr("previous"), () => { S.cursors.pop(); sliceDiff(); }, {cls: "small", off: S.cursors.length < 2}),
      btn("next", tr("next"), () => { S.cursors.push(page.next); sliceDiff(); }, {cls: "small", off: !page.next})) : null);
}
// `index` lists the files only; the code is then in the centre.
export function files(c, index = false) {
  const d = S.diff;
  if (!d) return S.diffError ? box("div", "blank", hint(tr(S.diffError)), btn("again", tr("retry"), invalidate, {cls: "small"})) : S.loading ? hint(tr("loading")) : hint(tr("noLines"));
  if (!d.count) return hint(tr("noLines"));
  const move = to => { S.fileOffset = to; sliceDiff(); };
  return box("div", "files", d.truncated ? hint(tr("truncated")) : null,
    ...d.names.map((f, i) => {
      const at = d.offset + i, open = S.fileOpen && d.index === at;
      const b = rowBtn("file" + at, "file", () => openFile(at, index), index && open, index ? icon("file") : icon("right", "turn" + (open ? " open" : "")), pathName(f.path),
        f.binary ? el("span", tr("binaryShort"), "small") : stats(f), said(el("span", f.status, "status s" + f.status), tr("status_" + (["A", "M", "D", "R"].includes(f.status) ? f.status : "M"))));
      if (!index) b.setAttribute("aria-expanded", String(open));
      const n = box("section", "file-part", b, open && !index ? filePart(c) : null); n.dataset.key = "part" + at; return n;
    }),
    d.count > d.names.length ? box("div", "pager", btn("files-prev", tr("previous"), () => move(d.offset - 24), {cls: "small", off: !d.offset}),
      btn("files-next", tr("next"), () => move(d.offset + 24), {cls: "small", off: d.offset + 24 >= d.count})) : null);
}
const lapse = (label, value) => { const code = el("code", value); return box("div", "copy-row", el("span", label), code, btn("copy-" + label, tr("copy"), ev => copyText(value, ev.currentTarget, code), {i: "copy", quiet: true, cls: "icon-btn"})); };

function reviewTab() {
  const c = candidate();
  if (!c) return [box("div", "blank", icon("review"), hint(tr(S.detail ? "noCandidate" : "loading")))];
  const rv = counterReview(cards(), c), fresh = S.fresh.get(key(S.task, c.cand)) || [], all = candidates();
  const goLine = (r, p) => { openFile(p.index, true); Object.assign(S, {fileOffset: Math.floor(p.index / 24) * 24, cursors: p.cursors ?? [[0, -1]]}); if (p.cursors) S.jump = {note: r.id}; sliceDiff(); };
  const note = r => {
    const p = r.path ? S.diff?.places?.[r.id] : null, gone = !p ? null : p.index === null ? "fileGone" : r.line != null && !p.cursors ? "lineGone" : null;
    return counterRow(r, fresh.includes(r.id), p && !gone ? () => goLine(r, p) : null, gone);
  };
  const [run, ...checks] = checkPanel(c);
  const more = box("details", "more", el("summary", tr("details")), lapse(tr("commit"), c.cand), present(c.base) ? lapse(tr("base"), c.base) : null,
    c.dirty == null ? null : box("div", "copy-row", el("span", tr("dirty")), el("span", tr(c.dirty ? "yes" : "no"))));
  more.dataset.key = "more-" + c.id;
  return [
    all.length > 1 ? box("div", "picks", ...all.map((x, i) => btn("cand-" + x.id, tr("round", {n: num(i + 1)}) + " " + shortSHA(x.cand), () => show("task", {cand: x.cand, side: "review", wide: S.wide}), {cls: "pick", on: x.id === c.id}))) : null,
    box("section", "summary",
      box("div", "who", avatar(c.seat), box("div", "two", box("span", "top", name(c.seat), el("code", shortSHA(c.cand))), el("span", date(c.at), "sub")),
        el("span", c.verdict ? tr("verdict_" + c.verdict) : c.receipt ? tr("undecided") : tr("noReceipt"), "badge " + (c.verdict === "PASS" ? "good" : c.verdict === "FAIL" || c.receipt ? "needs" : ""))),
      present(c.note) ? prose(c.note) : null, c.unsigned === true ? el("p", tr("unsigned"), "small") : null),
    part(tr("counters"), can(c, "counter") ? btn("add-counter", tr("addCounter"), () => openForm("counter", c, {path: S.wide ? S.diff?.file?.path : ""}), {i: "plus", quiet: true, cls: "icon-btn", off: !canWrite()}) : null,
      rv.rows.length ? rv.rows.map(note) : hint(tr(rv.complete ? "noCounter" : "incomplete")),
      rv.rows.length && !rv.complete ? hint(tr("incomplete")) : null),
    part(tr("hostChecks"), run, box("div", "checks", ...checks)),
    c.receipt ? part(tr("receipt"), el("span", tr("work_" + c.receipt.work), "small" + (c.receipt.work === "DONE" ? "" : " needs")), el("pre", c.receipt.text, "mono output")) : null,
    part(tr("changes"), box("span", "side", c.files == null ? null : el("span", count("fileCount", c.files), "small"), stats(c),
      btn("wide", tr(S.wide ? "shrink" : "expand"), () => { S.wide = !S.wide; if (S.wide && narrow.matches) S.sideOpen = false; if (!S.diff) invalidate(); else paint(); }, {i: S.wide ? "shrink" : "expand", quiet: true, cls: "icon-btn wide-btn"})),
      files(c, S.wide)),
    more];
}
export function widePage() {
  const c = candidate(); if (!c) return hint(tr("noCandidate"));
  return box("div", "wide-diff", box("div", "wide-top", el("h1", tr("changes")), el("code", shortSHA(c.cand)), c.files == null ? null : el("span", count("fileCount", c.files), "small"), stats(c),
    btn("wide-close", tr(S.split ? "closeChanges" : "backToChat"), () => { S.wide = false; paint(); }, S.split ? {i: "close", quiet: true, cls: "icon-btn"} : {i: "chat", cls: "small ghost"})), files(c));
}
function taskTab() {
  const d = S.detail; if (!d) return [hint(tr("loading"))];
  const rules = cards().filter(c => c.type === "rule"), rule = rules.at(-1), all = dispatches().toReversed();
  return [
    box("section", "summary", el("h1", d.task.title)),
    present(d.task.acceptance) ? part(tr("acceptance"), null, prose(d.task.acceptance)) : null,
    rule && rule.text !== d.task.acceptance ? part(tr("ruleNow"), el("span", tr("version", {n: num(rule.rev)}), "small"), prose(rule.text)) : null,
    part(tr("dispatches"), mayDo("dispatch") ? btn("assign", tr("assign"), () => openForm("dispatch"), {i: "plus", quiet: true, cls: "icon-btn", off: !canWrite()}) : null,
      all.length ? all.map(c => { const n = box("div", "assignment", avatar(c.seat), box("div", "two", box("span", "top", name(c.seat), el("span", strings(tr(c.role), tr("round", {n: num(c.gen)}), earlier(c)), "small")),
        box("span", "sub", dispatchState(c), el("time", clock(c.at)))), ...dispatchButtons(c, false)); n.dataset.key = c.id; return n; }) : hint(tr("noDispatch")))];
}
function docsTab() {
  const d = S.docs, open = S.path && d?.path === S.path;
  if (S.docsError) return [box("div", "blank", hint(tr(S.docsError)), btn("docs-again", tr("retry"), () => { S.path = ""; S.docsError = ""; invalidate(); }, {cls: "small"}))];
  if (!d) return [hint(tr("loading"))];
  if (S.path) return [box("div", "crumbs", btn("docs-back", tr("back"), () => { S.path = ""; paint(); }, {i: "back", quiet: true, cls: "icon-btn"}), el("span", tr("docs")), el("span", "/"), el("strong", S.path)),
    open ? /\.(md|markdown)$/i.test(S.path) ? prose(d.text, "doc") : el("pre", d.text, "mono output") : hint(tr("loading"))];
  return [list(d.files).length ? box("div", "doc-list", ...d.files.map(p => rowBtn("doc-" + p, "file", () => show("task", {side: "docs", path: p, wide: S.wide}), false, icon("file"), pathName(p)))) : hint(tr("noDocs"))];
}
const closeSide = () => { S.sideOpen = false; if (!S.split) S.wide = false; paint(); };
export function sideBar() {
  const tabs = [["review", "review", "reviewTab"], ["task", "tasks", "task"], ["docs", "files", "docs"]];
  return [btn("side-back", tr("back"), closeSide, {i: "back", quiet: true, cls: "icon-btn side-back"}),
    ...tabs.map(([v, i, label]) => btn("side-" + v, tr(label), () => { if (!S.split && S.side !== v) S.wide = false; S.side = v; invalidate(); }, {i, cls: "tab", on: S.side === v})),
    btn("side-close", tr("hidePanel"), closeSide, {i: "panelRight", quiet: true, cls: "icon-btn side-close"})];
}
export const sideBody = () => S.side === "review" ? reviewTab() : S.side === "task" ? taskTab() : docsTab();
export function judgeDock() {
  const c = candidate(), rv = c && counterReview(cards(), c);
  return S.auth && c && docked(c) && rv.complete ? judgeButtons(c, rv) : [];
}

// After a choice in the list, once its page of lines is here.
export function showPlace() {
  if (!S.jump || S.jump.file !== undefined && S.diff?.index !== S.jump.file) return;
  const {file, note} = S.jump, n = document.querySelector(note === undefined ? `#changes [data-key="file${file}"]` : `[data-note="${CSS.escape(note)}"]`);
  if (!n) return;
  S.jump = null;
  if (note === undefined) return n.scrollIntoView({block: "start"});
  n.scrollIntoView({block: "center"}); n.focus({preventScroll: true});
}

// --- a counterexample tied to one new line; the field survives repainting
const allowLine = e => canWrite() && S.view === "task" && S.task === e.task && candidate()?.id === e.card && can(candidate(), "counter");
export function mountLineEdit() {
  const host = $("lineHost"), e = S.lineEdit;
  if (!host || !e) return;
  let field = host.querySelector("textarea");
  const w = S.inline.get(e.key), stop = !!w?.busy || !!w?.retry;
  if (!field) {
    field = el("textarea"); field.id = "lineText"; field.rows = 2; field.value = S.drafts.get(e.key) || "";
    field.addEventListener("input", () => { S.drafts.set(e.key, field.value); });
    field.addEventListener("keydown", ev => { if (ev.key === "Escape") { ev.stopPropagation(); S.lineEdit = null; paint(); } });
    const issue = el("p", null, "issue"); issue.id = "lineIssue"; issue.setAttribute("role", "alert");
    const submit = el("button", null, "btn small"); submit.id = "lineSubmit"; submit.type = "submit";
    const form = box("form", "line-form", join(el("label"), el("span", tr("commentLine", {n: num(e.line)})), field), issue,
      box("div", "actions", submit, btn("line-close", tr("cancel"), () => { S.lineEdit = null; paint(); }, {cls: "ghost small"})));
    form.onsubmit = ev => {
      ev.preventDefault(); if (!allowLine(e)) return;
      const w = S.inline.get(e.key) || {};
      if (!w.retry && !field.value.trim()) { w.issue = "needFields"; S.inline.set(e.key, w); mountLineEdit(); return; }
      inlineWrite(e.key, taskURL(e.task) + "/counter", {cand: e.cand, text: field.value, path: e.path, line: e.line},
        {clear: () => { S.drafts.delete(e.key); if (S.lineEdit?.key === e.key) S.lineEdit = null; }});
    };
    host.append(form);
  }
  field.readOnly = stop; $("lineSubmit").disabled = !!w?.busy || !allowLine(e);
  $("lineSubmit").textContent = tr(w?.busy ? "busy" : w?.retry ? "retry" : "addCounter");
  $("lineIssue").textContent = w?.issue ? words(w.issue) : "";
}
