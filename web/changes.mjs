// The changes, one place at a time: which were looked at, what is wrong with a line, and three ways to see it.
import {S, $, tr, words, who, num, strings, cards, candidate, can, key, list, looked, look, count} from "./state.mjs";
import {el, join, box, btn, rowBtn, hint, icon, stats, pathName, said, named} from "./bits.mjs";
import {counterReview, diffAnchor} from "./model.mjs";
import {sliceDiff, taskURL, paint, invalidate} from "./net.mjs";
import {inlineWrite, canWrite} from "./forms.mjs";

const lineKey = (task, cand, anchor) => key("line", task, cand, anchor.path, anchor.line);
const mark = i => S.cand + ":" + i;
const spots = () => list(S.diff?.spots);
const isOpen = i => S.opened.get(mark(i)) ?? !looked(S.cand).includes(i);
const here = i => { const s = spots()[i]; return s && S.diff.index === s.f && S.diff.page.rows.some(r => r.h === s.h); };
export function goSpot(i, jump = {spot: i}) {
  if (!spots()[i]) return;
  S.spot = i; S.opened.set(mark(i), true); S.lineEdit = null; S.jump = jump;
  if (here(i)) return paint();
  S.want = i; sliceDiff(); paint();
}
// A file without a changed line has no place of its own, so stepping starts from the file on screen.
export function stepSpot(by) {
  const all = spots(), now = all[S.spot], f = S.diff?.index;
  if (now?.f === f || !S.diff?.file) return goSpot(S.spot + by);
  goSpot(by > 0 ? all.findIndex(s => s.f > f) : all.findLastIndex(s => s.f < f));
}
function openFile(index) {
  const first = spots().findIndex(s => s.f === index);
  if (first >= 0) return goSpot(first);
  S.fileIndex = index; S.want = null; S.cursors = [[0, -1]]; S.lineEdit = null; sliceDiff();
}
// Seen folds it away and moves on to the next one that was not seen.
function see(i) {
  const on = !looked(S.cand).includes(i); look(S.cand, i, on); S.opened.delete(mark(i));
  if (!on) return paint();
  const all = spots(), next = all.findIndex((_, k) => k > i && !looked(S.cand).includes(k));
  if (next >= 0) goSpot(next); else paint();
}
// The line's own characters, cut where a colour begins or ends.
function code(r) {
  const n = el("span", null, "t"), marks = list(r.m); let at = 0;
  n.source = r.t + "\0" + marks.join();
  for (const [from, to, kind] of marks) { if (from > at) n.append(r.t.slice(at, from)); n.append(el("span", r.t.slice(from, to), "h" + kind)); at = to; }
  n.append(r.t.slice(at)); return n;
}
function noteRow(r, fresh) {
  const closed = r.open === false; // anything else still counts against the change
  const card = box("div", "note" + (closed ? " closed" : "") + (fresh ? " new" : ""), icon(closed ? "done" : "counter", closed ? "good" : "needs"),
    box("div", "", box("p", "small", el("strong", tr(fresh ? "new" : closed ? "resolved" : "unresolved")), el("span", strings(who(r.by), tr("lineNumber", {n: num(r.line)})))), el("p", r.text)));
  card.tabIndex = -1; card.dataset.note = r.id;
  const row = box("div", "ln-note", card); row.dataset.key = "note-" + r.id; return row;
}
function lines(c, file, rows) {
  const fresh = S.fresh.get(key(S.task, c.cand)) || [], out = [];
  const notes = Map.groupBy(counterReview(cards(), c).rows.filter(r => r.path === file.path && r.line != null), r => r.line);
  for (const r of rows) {
    const anchor = diffAnchor(file.path, r), k = anchor && lineKey(S.task, c.cand, anchor), selectable = anchor && can(c, "counter");
    const write = () => { S.lineEdit = {...anchor, key: k, task: S.task, cand: c.cand, card: c.id}; paint(); $("lineText")?.focus({preventScroll: true}); };
    let no = el("span", String(r.n ?? r.o ?? ""), r.n == null ? "old" : "");
    if (selectable) no = named(rowBtn("comment-" + k, "line", write, false, no, icon("plus")), tr("commentLine", {n: num(r.n)}));
    out.push(box("div", "ln" + (r.k === "+" ? " add" : r.k === "-" ? " del" : ""), box("span", "no", no), said(el("span", r.k === "-" ? "−" : r.k, "k"), r.k === " " ? "" : tr(r.k === "+" ? "status_A" : "status_D")), code(r)));
    if (anchor) for (const x of notes.get(r.n) ?? []) out.push(noteRow(x, fresh.includes(x.id)));
    if (selectable && S.lineEdit?.key === k) {
      const host = el("div", null, "ln-note fresh", "host-" + k); host.id = "lineHost"; host.dataset.island = ""; out.push(host);
    }
  }
  return out;
}
const between = (key, n) => n > 0 ? el("p", count(key, n), "gap") : null;
function spot(c, i, s, before) {
  const file = S.diff.file, rows = S.diff.page.rows.filter(r => r.h === s.h && r.header === undefined), seen = looked(c.cand).includes(i), open = here(i) && isOpen(i);
  const top = rowBtn("spot-top" + i, "spot-top", () => { if (open) { S.opened.set(mark(i), false); S.spot = i; paint(); } else goSpot(i); }, false,
    icon("right", "turn"), el("strong", tr("spotN", {n: num(i + 1)})), el("span", tr(s.from === s.to ? "spotLine" : "spotLines", {from: num(s.from), to: num(s.to)}), "small"), stats(s));
  top.setAttribute("aria-expanded", String(open));
  const n = box("section", "spot" + (i === S.spot ? " cur" : ""), box("header", "", top, btn("see" + i, tr("seenIt"), () => see(i), {i: "check", cls: "small see", on: seen})),
    box("div", "spot-body", box("div", "lines", ...(open ? lines(c, file, rows) : []))));
  n.dataset.key = "spot" + i;
  return [before ? between("sameBetween", s.from - before.to - 1) : between("sameBefore", s.from - 1), n];
}
function fileMap(d, marked) {
  const all = spots(), move = to => { S.fileOffset = to; S.want = null; sliceDiff(); };
  return box("div", "map", ...d.names.map((f, k) => {
    const at = d.offset + k, name = rowBtn("file" + at, "map-name", () => openFile(at), d.index === at, icon("file"), pathName(f.path), said(el("span", f.status, "status s" + f.status), tr("status_" + (["A", "M", "D", "R"].includes(f.status) ? f.status : "M"))));
    const segs = box("div", "segs", ...all.map((s, i) => [s, i]).filter(([s]) => s.f === at).slice(0, 60).map(([s, i]) => {
      const b = rowBtn("seg" + i, `seg w${Math.min(4, Math.ceil(Math.log10(1 + s.adds + s.dels) * 2))}` + (looked(S.cand).includes(i) ? " seen" : "") + (marked.has(i) ? " has" : "") + (i === S.spot ? " cur" : ""), () => goSpot(i));
      return named(b, tr("toSpot", {n: num(i + 1)}));
    }));
    const row = box("div", "map-row", name, segs, f.binary ? el("span", tr("binaryShort"), "small") : stats(f)); row.dataset.key = "map" + at; return row;
  }), d.count > d.names.length ? box("div", "pager", btn("files-prev", tr("previous"), () => move(d.offset - 24), {cls: "small", off: !d.offset}),
    btn("files-next", tr("next"), () => move(d.offset + 24), {cls: "small", off: d.offset + 24 >= d.count})) : null);
}
const LOOKS = [["both", "lookBoth"], ["before", "lookBefore"], ["after", "lookAfter"]];
export function changesTab() {
  const c = candidate(), d = S.diff;
  if (!c) return [box("div", "blank", icon("review"), el("strong", tr("noChanges")), hint(tr("noChangesText")))];
  if (!d) return [S.diffError ? box("div", "blank", hint(tr(S.diffError)), btn("again", tr("retry"), invalidate, {cls: "small"})) : hint(tr(S.loading ? "loading" : "noLines"))];
  if (!d.count) return [hint(tr("noLines"))];
  const all = spots(), marked = new Set(), {file, page} = d;
  for (const r of counterReview(cards(), c).rows) if (r.open !== false) { const p = d.places?.[r.id]; if (p?.h !== undefined) marked.add(all.findIndex(s => s.f === p.index && s.h === p.h)); }
  const modes = box("div", "segment", ...LOOKS.map(([v, label]) => btn("look-" + v, tr(label), () => { S.look = v; paint(); }, {on: S.look === v})));
  modes.setAttribute("role", "group"); modes.setAttribute("aria-label", tr("lookAs"));
  const mine = all.map((s, i) => [s, i]).filter(([s]) => s.f === d.index), i = S.spot;
  const body = box("div", "dx-file", el("h2", file.path), file.truncated ? hint(tr("truncated")) : null,
    file.binary ? hint(tr("binary")) : !mine.length ? hint(tr("noLines")) : mine.map(([s, i], k) => spot(c, i, s, mine[k - 1]?.[0])),
    S.cursors.length > 1 || page.next ? box("div", "pager", btn("prev", tr("linesBefore"), () => { S.cursors.pop(); S.want = null; sliceDiff(); }, {cls: "small", off: S.cursors.length < 2}),
      btn("next", tr("linesAfter"), () => { S.cursors.push(page.next); S.want = null; sliceDiff(); }, {cls: "small", off: !page.next})) : null);
  body.dataset.mode = S.look; body.dataset.key = "dx" + d.index;
  return [d.truncated ? hint(tr("truncated")) : null, fileMap(d, marked),
    all.length ? box("div", "dx-tools", modes, el("span", tr("spotCount", {i: num(i + 1), n: num(all.length), seen: num(looked(c.cand).filter(x => x < all.length).length)}), "dx-count small"),
      box("span", "dx-step", btn("spot-prev", tr("spotPrev"), () => stepSpot(-1), {i: "up", quiet: true, cls: "icon-btn", off: i <= 0}), btn("spot-next", tr("spotNext"), () => stepSpot(1), {i: "down", quiet: true, cls: "icon-btn", off: i >= all.length - 1}))) : null, body];
}
// From a counterexample in the list to the line it is about.
export function goLine(r, p) {
  const i = spots().findIndex(s => s.f === p.index && s.h === p.h);
  S.side = "changes"; S.sideOpen = true;
  if (i >= 0) { S.spot = i; S.opened.set(mark(i), true); }
  Object.assign(S, {fileIndex: p.index, fileOffset: Math.floor(p.index / 24) * 24, cursors: p.cursors ? [...p.cursors] : [[0, -1]], want: null, lineEdit: null, look: S.look === "before" ? "both" : S.look, jump: p.cursors ? {note: r.id} : null});
  sliceDiff(); paint();
}
// Once what was chosen is on the page, bring it into view. Only once.
export function showPlace() {
  if (!S.jump) return;
  const {spot, note} = S.jump, n = note === undefined ? here(spot) && $("sideBody").querySelector(`[data-key="spot${spot}"]`) : document.querySelector(`[data-note="${CSS.escape(note)}"]`);
  if (!n) return;
  S.jump = null;
  if (note === undefined) return n.scrollIntoView({block: "nearest"});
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
    const form = box("form", "line-form", join(el("label"), el("span", tr("lineAsk", {n: num(e.line)})), field), issue,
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
