// The right side: what to check before deciding, the task itself, and the project's notes.
import {S, $, tr, num, count, clock, date, strings, present, cards, candidates, dispatches, candidate, mayDo, can, list, shortSHA, key} from "./state.mjs";
import {el, join, box, btn, rowBtn, hint, icon, avatar, name, prose, stats, pathName, copyText, said} from "./bits.mjs";
import {counterReview, diffAnchor} from "./model.mjs";
import {show, sliceDiff, taskURL, paint, invalidate} from "./net.mjs";
import {inlineWrite, judgeButtons, counterRow, openForm, canWrite} from "./forms.mjs";
import {dispatchState, dispatchButtons} from "./stream.mjs";

const part = (title, extra, ...nodes) => box("section", "part", box("div", "part-top", el("h2", title), extra), ...nodes);
const lineKey = (task, cand, anchor) => key("line", task, cand, anchor.path, anchor.line);
function openFile(index) {
  if (index === S.fileIndex && S.diff?.index === index) { S.fileOpen = !S.fileOpen; return paint(); }
  S.fileIndex = index; S.fileOpen = true; S.cursors = [[0, -1]]; S.lineEdit = null; sliceDiff(); paint();
}
function table(c, file, page) {
  const body = el("tbody"), headRow = el("tr");
  for (const label of ["oldLine", "newLine", "change", "text"]) { const th = join(el("th"), el("span", tr(label), "sr-only")); th.scope = "col"; headRow.append(th); }
  for (const r of page.rows) {
    if (r.header !== undefined) { const cell = el("td", r.header); cell.colSpan = 4; body.append(box("tr", "hunk", cell)); continue; }
    const anchor = diffAnchor(file.path, r), k = anchor && lineKey(S.task, c.cand, anchor), selectable = anchor && can(c, "counter");
    const write = () => { S.lineEdit = {...anchor, key: k, task: S.task, cand: c.cand, card: c.id}; paint(); $("lineText")?.focus({preventScroll: true}); };
    let text = el("span", r.t);
    if (selectable) { text = rowBtn("comment-" + k, "line", write, false, el("span", r.t || "\u00a0")); text.setAttribute("aria-label", tr("commentLine", {n: num(r.n)}) + ": " + r.t); }
    body.append(box("tr", (r.k === "+" ? "add" : r.k === "-" ? "del" : "") + (selectable ? " selectable" : ""),
      el("td", r.o == null ? "" : String(r.o)), el("td", r.n == null ? "" : String(r.n)), el("td", r.k), join(el("td"), text)));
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
export function files(c) {
  const d = S.diff;
  if (!d) return S.diffError ? box("div", "blank", hint(tr(S.diffError)), btn("again", tr("retry"), invalidate, {cls: "small"})) : S.loading ? hint(tr("loading")) : hint(tr("noLines"));
  if (!d.count) return hint(tr("noLines"));
  const move = to => { S.fileOffset = to; sliceDiff(); };
  return box("div", "files", d.truncated ? hint(tr("truncated")) : null,
    ...d.names.map((f, i) => {
      const index = d.offset + i, open = S.fileOpen && d.index === index;
      const b = rowBtn("file" + index, "file", () => openFile(index), false, icon("right", "turn" + (open ? " open" : "")), pathName(f.path),
        f.binary ? el("span", tr("binaryShort"), "small") : stats(f), said(el("span", f.status, "status s" + f.status), tr("status_" + (["A", "M", "D", "R"].includes(f.status) ? f.status : "M"))));
      b.setAttribute("aria-expanded", String(open));
      const n = box("section", "file-part", b, open ? filePart(c) : null); n.dataset.key = "part" + index; return n;
    }),
    d.count > d.names.length ? box("div", "pager", btn("files-prev", tr("previous"), () => move(d.offset - 24), {cls: "small", off: !d.offset}),
      btn("files-next", tr("next"), () => move(d.offset + 24), {cls: "small", off: d.offset + 24 >= d.count})) : null);
}
const lapse = (label, value) => { const code = el("code", value); return box("div", "copy-row", el("span", label), code, btn("copy-" + label, tr("copy"), ev => copyText(value, ev.currentTarget, code), {i: "copy", quiet: true, cls: "icon-btn"})); };

function reviewTab() {
  const c = candidate();
  if (!c) return [box("div", "blank", icon("review"), hint(tr(S.detail ? "noCandidate" : "loading")))];
  const rv = counterReview(cards(), c), fresh = S.fresh.get(key(S.task, c.cand)) || [], all = candidates();
  const goLine = r => { const i = S.diff?.names.findIndex(f => f.path === r.path) ?? -1; if (i >= 0) { S.fileIndex = S.diff.offset + i; S.fileOpen = true; S.cursors = [[0, -1]]; sliceDiff(); } };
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
      rv.rows.length ? rv.rows.map(r => counterRow(r, fresh.includes(r.id), S.diff?.names.some(f => f.path === r.path) ? () => goLine(r) : null)) : hint(tr(rv.complete ? "noCounter" : "incomplete")),
      rv.rows.length && !rv.complete ? hint(tr("incomplete")) : null),
    c.receipt ? part(tr("receipt"), el("span", tr("work_" + c.receipt.work), "small " + (c.receipt.work === "DONE" ? "good" : "needs")), el("pre", c.receipt.text, "mono output")) : null,
    part(tr("changes"), box("span", "side", c.files == null ? null : el("span", count("fileCount", c.files), "small"), stats(c),
      btn("wide", tr(S.wide ? "shrink" : "expand"), () => { S.wide = !S.wide; S.mode = "chat"; if (!S.diff) invalidate(); else paint(); }, {i: S.wide ? "shrink" : "expand", quiet: true, cls: "icon-btn wide-btn"})),
      S.wide ? hint(tr("shownInCentre")) : files(c)),
    more];
}
export function widePage() {
  const c = candidate(); if (!c) return hint(tr("noCandidate"));
  return box("div", "wide-diff", box("div", "wide-top", el("h1", tr("changes")), el("code", shortSHA(c.cand)), c.files == null ? null : el("span", count("fileCount", c.files), "small"), stats(c),
    btn("wide-close", tr("backToChat"), () => { S.wide = false; paint(); }, {i: "chat", cls: "small ghost"})), files(c));
}
function taskTab() {
  const d = S.detail; if (!d) return [hint(tr("loading"))];
  const rules = cards().filter(c => c.type === "rule"), rule = rules.at(-1), all = dispatches().toReversed();
  return [
    box("section", "summary", el("h1", d.task.title)),
    present(d.task.acceptance) ? part(tr("acceptance"), null, prose(d.task.acceptance)) : null,
    rule && rule.text !== d.task.acceptance ? part(tr("ruleNow"), el("span", tr("version", {n: num(rule.rev)}), "small"), prose(rule.text)) : null,
    part(tr("dispatches"), mayDo("dispatch") ? btn("assign", tr("assign"), () => openForm("dispatch"), {i: "plus", quiet: true, cls: "icon-btn", off: !canWrite()}) : null,
      all.length ? all.map(c => { const n = box("div", "assignment", avatar(c.seat), box("div", "two", box("span", "top", name(c.seat), el("span", strings(tr(c.role), tr("round", {n: num(c.gen)})), "small")),
        box("span", "sub", dispatchState(c), el("time", clock(c.at)))), ...dispatchButtons(c)); n.dataset.key = c.id; return n; }) : hint(tr("noDispatch")))];
}
function docsTab() {
  const d = S.docs, open = S.path && d?.path === S.path;
  if (S.docsError) return [box("div", "blank", hint(tr(S.docsError)), btn("docs-again", tr("retry"), () => { S.path = ""; S.docsError = ""; invalidate(); }, {cls: "small"}))];
  if (!d) return [hint(tr("loading"))];
  if (S.path) return [box("div", "crumbs", btn("docs-back", tr("back"), () => { S.path = ""; paint(); }, {i: "back", quiet: true, cls: "icon-btn"}), el("span", tr("docs")), el("span", "/"), el("strong", S.path)),
    open ? /\.(md|markdown)$/i.test(S.path) ? prose(d.text, "doc") : el("pre", d.text, "mono output") : hint(tr("loading"))];
  return [list(d.files).length ? box("div", "doc-list", ...d.files.map(p => rowBtn("doc-" + p, "file", () => show("task", {side: "docs", path: p, wide: S.wide}), false, icon("file"), pathName(p)))) : hint(tr("noDocs"))];
}
const closeSide = () => { S.sideOpen = false; S.wide = false; paint(); };
export function sideBar() {
  const tabs = [["review", "review", "reviewTab"], ["task", "tasks", "task"], ["docs", "files", "docs"]];
  return [btn("side-back", tr("back"), closeSide, {i: "back", quiet: true, cls: "icon-btn side-back"}),
    ...tabs.map(([v, i, label]) => btn("side-" + v, tr(label), () => { if (S.side !== v) S.wide = false; S.side = v; invalidate(); }, {i, cls: "tab", on: S.side === v})),
    btn("side-close", tr("hidePanel"), closeSide, {i: "panelRight", quiet: true, cls: "icon-btn side-close"})];
}
export const sideBody = () => S.side === "review" ? reviewTab() : S.side === "task" ? taskTab() : docsTab();
export function judgeDock() {
  const c = S.view === "task" && S.sideOpen && S.side === "review" && candidate(), rv = c && counterReview(cards(), c);
  return S.auth && rv?.complete ? judgeButtons(c, rv) : [];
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
    const submit = el("button", null, "btn go small"); submit.id = "lineSubmit"; submit.type = "submit";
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
  $("lineIssue").textContent = w?.issue ? tr(w.issue) : "";
}
