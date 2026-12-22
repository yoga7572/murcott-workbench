// The right side: the changes, what to check before deciding, the task itself, its terminals and its record.
import {S, tr, who, num, date, clock, strings, present, cards, candidates, dispatches, candidate, can, list, shortSHA, key, docked, earlier} from "./state.mjs";
import {el, box, btn, rowBtn, hint, icon, avatar, name, prose, stats, pathName, copyText} from "./bits.mjs";
import {counterReview} from "./model.mjs";
import {show, paint, invalidate} from "./net.mjs";
import {judgeButtons, counterRow, openForm, canWrite} from "./forms.mjs";
import {dispatchState, dispatchButtons, terminalTab} from "./stream.mjs";
import {checkPanel} from "./checks.mjs";
import {seatLine} from "./rail.mjs";
import {changesTab, goLine} from "./changes.mjs";
import {recordTab, records} from "./record.mjs";
import {TABS, tabButton, closeSide} from "./task.mjs";
import {toggleMax} from "./split.mjs";

const part = (title, extra, ...nodes) => box("section", "part", box("div", "part-top", el("h2", title), extra), ...nodes);
const rounds = () => { const all = candidates(); return all.length > 1 ? box("div", "picks", ...all.map((x, i) => btn("cand-" + x.id, tr("round", {n: num(x.gen ?? i + 1)}) + " " + shortSHA(x.cand), () => show("task", {cand: x.cand}), {cls: "pick", on: x.cand === S.cand}))) : null; };
const lapse = (label, value) => { const code = el("code", value); return box("div", "copy-row", el("span", label), code, btn("copy-" + label, tr("copy"), ev => copyText(value, ev.currentTarget, code), {i: "copy", quiet: true, cls: "icon-btn"})); };

function reviewTab() {
  const c = candidate();
  if (!c) return [S.detail ? box("div", "blank", icon("rule"), el("strong", tr("noReview")), hint(tr("noReviewText"))) : hint(tr("loading"))];
  const rv = counterReview(cards(), c), fresh = S.fresh.get(key(S.task, c.cand)) || [];
  const note = r => {
    const p = r.path ? S.diff?.places?.[r.id] : null, gone = !p ? null : p.index === null ? "fileGone" : r.line != null && !p.cursors ? "lineGone" : null;
    return counterRow(r, fresh.includes(r.id), p && !gone ? () => goLine(r, p) : null, gone);
  };
  const [run, ...checks] = checkPanel(c);
  const more = box("details", "more", el("summary", tr("details")), lapse(tr("commit"), c.cand), present(c.base) ? lapse(tr("base"), c.base) : null,
    c.dirty == null ? null : box("div", "copy-row", el("span", tr("dirty")), el("span", tr(c.dirty ? "yes" : "no"))));
  more.dataset.key = "more-" + c.id;
  return [
    rounds(),
    box("section", "summary",
      box("div", "who", avatar(c.seat), box("div", "two", box("span", "top", name(c.seat), el("code", shortSHA(c.cand))), el("span", date(c.at), "sub")),
        el("span", c.verdict ? tr("verdict_" + c.verdict) : c.receipt ? tr("undecided") : tr("noReceipt"), "badge " + (c.verdict === "PASS" ? "good" : c.verdict === "FAIL" || c.receipt ? "needs" : ""))),
      present(c.note) ? prose(c.note) : null, c.verdict && c.unsigned === true ? el("p", tr("unsigned"), "small") : null),
    part(tr("hostChecks"), run, box("div", "checks", ...checks)),
    part(tr("counters"), can(c, "counter") ? btn("add-counter", tr("addCounter"), () => openForm("counter", c), {i: "plus", quiet: true, cls: "icon-btn", off: !canWrite()}) : null,
      rv.rows.length ? rv.rows.map(note) : hint(tr(rv.complete ? "noCounter" : "incomplete")),
      rv.rows.length && !rv.complete ? hint(tr("incomplete")) : null),
    c.receipt ? part(tr("receipt"), el("span", tr("work_" + c.receipt.work), "small" + (c.receipt.work === "DONE" ? "" : " needs")), el("pre", c.receipt.text, "mono output")) : null,
    more];
}
function taskTab() {
  const d = S.detail; if (!d) return [hint(tr("loading"))];
  const rules = cards().filter(c => c.type === "rule"), rule = rules.at(-1), all = dispatches().toReversed();
  return [
    box("section", "summary", el("h1", d.task.title)),
    present(d.task.acceptance) ? part(tr("acceptance"), null, prose(d.task.acceptance)) : null,
    rule && rule.text !== d.task.acceptance ? part(tr("ruleNow"), el("span", tr("version", {n: num(rule.rev)}), "small"), prose(rule.text)) : null,
    part(tr("seatsHere"), null, ...list(S.state?.seats).filter(s => s.name).map(s => { const line = seatLine(s), n = box("div", "assignment", avatar(s.id), box("div", "two", el("strong", s.name, "top"), el("span", line.text, "sub" + (line.needs ? " needs" : "")))); n.dataset.key = "here-" + s.id; return n; }), hint(tr("seatsHint"))),
    part(tr("dispatches"), null,
      all.length ? all.map(c => { const n = box("div", "assignment", avatar(c.seat), box("div", "two", box("span", "top", name(c.seat), el("span", strings(tr(c.role), tr("round", {n: num(c.gen)}), earlier(c)), "small")),
        box("span", "sub", dispatchState(c), el("time", clock(c.at)))), ...dispatchButtons(c, false)); n.dataset.key = c.id; return n; }) : hint(tr("noDispatch")))];
}
function docsBody() {
  const d = S.docs, open = S.path && d?.path === S.path;
  if (S.docsError) return [box("div", "blank", hint(tr(S.docsError)), btn("docs-again", tr("retry"), () => { S.path = ""; S.docsError = ""; invalidate(); }, {cls: "small"}))];
  if (!d) return [hint(tr("loading"))];
  if (S.path) return [box("div", "crumbs", btn("docs-back", tr("back"), () => { S.path = ""; paint(); }, {i: "back", quiet: true, cls: "icon-btn"}), el("strong", S.path)),
    open ? /\.(md|markdown)$/i.test(S.path) ? prose(d.text, "doc") : el("pre", d.text, "mono output") : hint(tr("loading"))];
  return [list(d.files).length ? box("div", "doc-list", ...d.files.map(p => rowBtn("doc-" + p, "file", () => show("docs", {path: p}), false, icon("file"), pathName(p)))) : hint(tr("noDocs"))];
}
export const docsPage = () => box("div", "column docs-page", el("h1", tr("docs")), ...docsBody());
export const sideBar = () => [btn("side-back", tr("back"), closeSide, {i: "back", quiet: true, cls: "icon-btn side-back"}),
  box("div", "side-tabs", ...TABS.map(t => tabButton(t, "tab"))), btn("side-close", tr("hidePanel"), closeSide, {i: "close", quiet: true, cls: "icon-btn side-close"})];
export function sideTop() {
  const c = candidate(), [, , label] = TABS.find(t => t[0] === S.side) ?? TABS[0], about = c && ["changes", "review"].includes(S.side);
  return [el("h1", tr(label)), about && typeof c.gen === "number" ? el("span", tr("round", {n: num(c.gen)}), "small") : null, about ? el("code", shortSHA(c.cand)) : null, about && S.side === "changes" ? stats(c) : null,
    S.side === "record" && S.detail ? el("span", tr("recCount", {n: num(records().length)}), "small") : null,
    S.side === "changes" ? btn("wide", tr(S.max ? "shrink" : "expand"), toggleMax, {i: S.max ? "shrink" : "expand", quiet: true, cls: "icon-btn wide-toggle"}) : null];
}
export const sideBody = () => S.side === "changes" ? [rounds(), ...changesTab()] : S.side === "review" ? reviewTab() : S.side === "task" ? taskTab() : S.side === "terminal" ? terminalTab() : recordTab();
export function judgeDock() {
  const c = candidate(), rv = c && counterReview(cards(), c);
  return S.auth && c && docked(c) && rv.complete ? judgeButtons(c, rv) : [];
}
