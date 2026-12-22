// The centre: one task as a conversation.
import {S, tr, has, backend, num, phrase, words, refusal, count, clock, ago, date, took, tookExactly, strings, present, cards, candidates, dispatches, dispatchCard, earlier, seatName, who, mayDo, can, list, shortSHA, key, mainPlace, waitsForOwner} from "./state.mjs";
import {el, join, box, btn, hint, icon, avatar, name, prose, spin, stats, said, fold} from "./bits.mjs";
import {counterReview} from "./model.mjs";
import {checkCard, checkIcon, checkTook, checkWord, checkTone, checkPlan} from "./checks.mjs";
import {timeline, toolKind, toolCounts, firstLine} from "./timeline.mjs";
import {show, activities, spoken, paint, segment} from "./net.mjs";
import {inlineWrite, inlineIssue, releaseAsk, judgeButtons, busy, canWrite} from "./forms.mjs";
import {nameSeat, mentionOf} from "./composer.mjs";

const KEEP = 160;
const ICONS = {read: "file", look: "search", edit: "edit", run: "terminal", web: "web", other: "tool"};
const mark = status => status === "running" ? spin() : status === "error" ? said(box("span", "mark bad", icon("close")), tr("failed")) :
  status === "ok" ? box("span", "mark", icon("check")) : null;
function toolLine(x) {
  const kind = toolKind(x.name), verb = kind === "other" ? x.name || tr("tool") : tr("verb_" + kind), long = String(x.title ?? "").length > 70;
  const head = [icon(ICONS[kind]), el("span", verb, "verb"), el("span", x.title ?? "", "what mono"), mark(x.status)];
  return fold(x.id, "tool" + (x.status === "error" ? " bad" : ""), head, present(x.detail) || long ?
    box("div", "output", long ? el("pre", x.title, "mono full") : null, present(x.detail) ? el("pre", x.detail, "mono") : null) : null);
}
export function toolSummary(items) {
  const s = toolCounts(items).map(({kind, n}) => count("did_" + kind, n)).join(tr("comma"));
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function tools(row) {
  if (row.items.length === 1) return toolLine(row.items[0]);
  const bad = row.items.filter(x => x.status === "error").length, kinds = toolCounts(row.items);
  return fold(row.id, "tool group", [icon(kinds.length === 1 ? ICONS[kinds[0].kind] : "terminal"), el("span", toolSummary(row.items), "verb"),
    bad ? el("span", count("failedCount", bad), "bad small") : mark("ok")], box("div", "inside", ...row.items.map(toolLine)));
}
// What a seat says and does stands on the left, beside its face; the owner's words stand on the right.
function turn(row) {
  const t = el("span", row.live ? tr("workingFor", {t: took(Date.now() - row.from)}) : row.to > row.from + 999 ? tr("workedFor", {t: took(row.to - row.from)}) : "", "for");
  if (row.live) t.dataset.since = String(row.from);
  return seatTurn(row.id, row.seat, box("div", "turn-top", name(row.seat), el("time", clock(row.from), "at"), t));
}
function seatTurn(k, id, ...nodes) {
  const body = box("div", "turn-body", ...nodes), n = box("section", "seat-turn", avatar(id), body);
  n.dataset.key = k; return {node: n, body, seat: id};
}
function owner(c) {
  const kept = c.mode === "aside" && (c.delivery ?? "none") === "none", to = seatName(c.to);
  const state = kept ? tr("asideKept") : c.to && c.delivery ? c.delivery === "none" ? tr("recorded") : tr("delivery_" + c.delivery) : "";
  const n = box("article", "mine" + (c.mode === "aside" ? " aside" : ""), box("div", "bubble", c.mode !== "aside" && to ? el("span", "@" + to, "to") : null, prose(c.text)),
    box("p", "meta", c.mode === "aside" ? el("span", tr("aside")) : null, el("time", clock(c.at)),
      present(state) ? el("span", state, c.delivery === "unknown" ? "warn" : "") : null));
  n.dataset.key = n.dataset.ref = c.id; n.tabIndex = -1; return n;
}
// One line for a fact in the ledger. Long words open in place.
function event(c, i, words, {text, side, cls = "", below, inside} = {}) {
  const long = present(text) && (text.length > 64 || text.includes("\n"));
  const head = [icon(i), join(el("span", null, "words"), words, present(text) ? el("span", firstLine(text, 200), "quote") : null), side];
  const n = fold(c.id, "event " + cls, head, inside ?? (long ? prose(text, "inside") : null));
  n.dataset.ref = c.id; n.tabIndex = -1;
  return below ? [n, ...below] : n;
}
export function dispatchButtons(d, main = mainPlace() === d.id) {
  return ["open", "send", "release"].filter(op => can(d, op) && !busy(key(op, d.id))?.ask).map(op => {
    const k = key(op, d.id), w = busy(k);
    return btn(k, tr(w?.busy ? "busy" : w?.retry ? "retry" : "do_" + op), () => inlineWrite(k, "/ui/dispatch/" + segment(d.id) + "/" + op, {}),
      {cls: main && op !== "release" && (op === "send" || !can(d, "send")) ? "go small" : "small", off: !canWrite() || !!w?.busy});
  });
}
const WAITS = ["not_ready", "awaiting_answer"];
const earlierTag = d => earlier(d) ? el("span", earlier(d), "tag small") : null;
export const dispatchState = d => {
  const bad = d.stage === "fault" || d.fault && !WAITS.includes(d.fault);
  return el("span", d.fault ? tr(has("fault_" + d.fault) ? "fault_" + d.fault : "fault_open_failed") : tr("stage_" + (d.stage ?? "unknown")), "small " + (bad ? "bad" : d.fault === "awaiting_answer" ? "needs" : ""));
};
const byCand = cand => candidates().find(x => x.cand === cand);
const roundOf = c => c.role === "review" ? byCand(c.target)?.gen : c.gen;
function dispatchEvent(c) {
  const acts = dispatchButtons(c), issues = [...["open", "send", "release"].map(op => inlineIssue(key(op, c.id))), releaseAsk(c.id)].filter(Boolean);
  const plan = checkPlan({commands: c.checks, auto: S.state?.project?.checks?.auto}), over = ["received", "replaced"].includes(c.stage);
  // Why it did not start, in full: the few words at the side have no room for what to do.
  if (c.fault && !has("fault_" + c.fault) && !issues.length) issues.push(el("p", words(refusal(c.fault)), "issue"));
  return event(c, "send", phrase(c.role === "review" ? "evReview" : "evDispatch", {seat: name(c.seat), n: num(roundOf(c))}),
    {side: earlier(c) ? box("span", "side", earlierTag(c), dispatchState(c)) : dispatchState(c), inside: over ? plan : null, below: [acts.length || issues.length ? box("div", "after", ...acts, ...issues) : null, over ? null : plan].filter(Boolean)});
}
const seeChanges = c => () => show("task", {task: S.task, cand: c.cand, side: "changes"});
function candidateRow(c) {
  const rv = counterReview(cards(), c), open = rv.rows.filter(r => r.open === true), n = {n: num(c.gen)};
  if (!waitsForOwner(c)) return event(c, "commit", phrase("evCandidate", {seat: name(c.seat), cand: el("code", shortSHA(c.cand))}),
    {text: c.note, side: box("span", "side", stats(c), btn("see-" + c.id, tr("viewChanges"), seeChanges(c), {cls: "link"}))});
  // Every line is a fact somebody established; the seat's own word comes last and says whose it is.
  const proof = (i, what, end, cls = "") => box("li", cls, i, el("span", what, "what"), end ? join(el("span", null, "end"), end) : null);
  const at = open.find(r => present(r.path)), own = open.every(r => r.by === "owner"), d = S.diff?.cand === c.cand && !S.diff.truncated ? S.diff : null;
  const report = c.receipt ? strings(c.receipt.work === "DONE" ? "" : tr("work_" + c.receipt.work), firstLine(c.receipt.text, 160) || tr("work_" + c.receipt.work)) : "";
  const n1 = box("article", "ask-card", box("div", "ask-main",
    box("div", "ask-title", el("span", null, "dot"), el("strong", tr(c.receipt?.work === "BLOCKED" ? "roundBlocked" : "roundReady", n)), el("time", ago(c.at))),
    box("ul", "proof",
      proof(checkIcon(c.checks?.state), tr("hostChecks") + tr("colon") + checkWord(c.checks), checkTook(c.checks), checkTone(c.checks?.state)),
      !rv.complete ? proof(icon("counter"), tr("incomplete"), null, "needs") : open.length ? proof(icon("counter"), count(own ? "yourOpen" : "openCount", open.length), at ? el("code", at.path.split("/").at(-1) + (at.line ? ":" + at.line : "")) : null, "needs") : proof(icon("counter", "faint"), tr("noCounter")),
      proof(icon("review", "faint"), c.files == null ? tr("changesUnknown") : count("changedFiles", c.files) + (d?.spots.length ? tr("comma") + count("inSpots", d.spots.length) : ""), stats(c)),
      proof(icon("bot"), c.receipt ? tr("itSays") + tr("colon") + report : tr("noReceipt"), null, "self"))),
    box("div", "ask-foot", ...(rv.complete ? judgeButtons(c, rv, mainPlace() === c.id) : []), btn("see-" + c.id, tr("viewChanges"), seeChanges(c), {i: "review", cls: "ghost open"})));
  n1.dataset.key = n1.dataset.ref = c.id; n1.tabIndex = -1; return n1;
}
function card(c) {
  switch (c.type) {
    case "dispatch": return dispatchEvent(c);
    case "candidate": return candidateRow(c);
    case "check": return checkCard(c);
    case "rule": return event(c, "rule", phrase("evRule", {n: num(c.rev)}), {text: c.text});
    case "receipt": return event(c, "packet", phrase(c.work === "DONE" ? "evDone" : "evBlocked", {seat: name(c.seat ?? c.by)}), {text: c.text, cls: c.work === "DONE" ? "" : "warn"});
    case "counter": return event(c, "counter", phrase("evCounter", {who: el("strong", who(c.by))}), {text: c.text,
      side: c.open === false ? el("span", tr("resolved"), "small") : present(c.path) ? el("code", c.path.split("/").at(-1) + (c.line ? ":" + c.line : ""), "small") : null, cls: c.open === false ? "" : "warn"});
    case "judge": return event(c, c.verdict === "PASS" ? "done" : "returned", phrase(c.verdict === "PASS" ? "evPass" : "evFail", {n: num(byCand(c.cand)?.gen), cand: el("code", shortSHA(c.cand))}),
      {text: c.text === c.verdict ? "" : c.text, side: c.unsigned === true ? el("span", tr("unsigned"), "small") : null, cls: c.verdict === "PASS" ? "good" : "warn"});
    case "question": return event(c, "alert", phrase("evQuestion", {seat: name(c.by)}), {text: c.text, cls: c.open ? "needs" : ""});
    default: return event(c, "packet", [], {text: c.text ?? ""});
  }
}
function rowNode(row) {
  switch (row.type) {
    case "text": { const n = prose(row.text, "said"); n.dataset.key = row.id; if (row.ref) { n.dataset.ref = row.ref; n.tabIndex = -1; } return n; }
    case "tools": return tools(row);
    case "owner": return owner(row.card);
    case "packet": return fold(row.id, "event", [icon("packet"), el("span", tr("packetSent"), "words")], el("pre", row.text, "mono output"));
    default: return card(row.card);
  }
}
// Nothing runs yet. A press names the seat under the words to come; only Send starts it.
const handOver = why => box("section", "hand", el("p", tr(why)), box("div", "picks", ...list(S.state?.seats).filter(s => s.name).map(s => {
  const b = btn("hand-" + s.id, s.name, () => nameSeat(s.id), {cls: "pick", off: !canWrite() || !mentionOf(s.id)?.does}); b.prepend(avatar(s.id)); return b;
})));
const asking = d => d.waiting === "answer" || S.acts.get(d.id)?.state === "waiting" || d.fault === "awaiting_answer";
// The question lives in the real terminal; this page can only show it and say where it is.
function waiting(d) {
  const mine = S.terminal?.dispatch === d.id ? S.terminal : null, at = mine?.address, app = el("strong", backend());
  const n = box("article", "ask-card ask", box("div", "ask-main", box("div", "ask-title", el("span", null, "dot"), el("strong", tr("stoppedToAsk")), earlierTag(d)),
    list(mine?.lines).length ? box("div", "screen", terminalLines(mine, 10)) : null,
    join(el("p"), phrase(at ? "answerAt" : "answerThere", {app, name: el("code", at || d.seat + "-")}))),
  box("div", "ask-foot", toTerminal(d)));
  n.dataset.key = "ask-" + d.id;
  return seatTurn("turn-ask-" + d.id, d.seat, box("div", "turn-top", name(d.seat)), n).node;
}
const toTerminal = d => btn("to-terminal-" + d.id, tr("seeTerminal"), () => show("task", {dispatch: d.id, side: "terminal"}), {i: "terminal", cls: "small"});
function tail(live, d) {
  if (!d) return mayDo("dispatch") ? handOver("handTo") : null;
  // Returned or blocked work goes nowhere by itself either.
  const dev = dispatches().findLast(c => c.role === "dev" && c.stage !== "replaced");
  if (dev?.stage === "received" && mayDo("dispatch")) {
    const last = cards().slice(cards().indexOf(dev)).findLast(c => c.type === "candidate" && c.seat === dev.seat);
    if (last?.verdict === "FAIL") return handOver("handAgain");
    if (!last) return handOver("handBlocked");
  }
  return live ? box("div", "row now", spin(), el("span", tr("working"))) : null;
}
function terminalLines(t, short) {
  const lines = list(t?.lines);
  return lines.length ? el("pre", (short ? lines.slice(-short) : lines).join("\n"), "mono", "terminal-text") : hint(tr("noOutput"));
}
// Rows of one seat gather beside its face until somebody else speaks.
function flow(rows) {
  const out = []; let now = null;
  const open = (k, seat) => { now = seatTurn(k, seat); out.push(now.node); };
  for (const row of rows) {
    if (row.type === "head") { now = turn(row); out.push(now.node); continue; }
    if (row.type === "text" || row.type === "tools") { (now ? now.body : {append: n => out.push(n)}).append(rowNode(row)); continue; }
    const c = row.card, waits = c?.type === "candidate" && waitsForOwner(c), nodes = [rowNode(row)].flat();
    if (waits && now?.seat !== c.seat) open("turn-" + c.id, c.seat);
    if (now && c && c.by === now.seat) now.body.append(...nodes); else { now = null; out.push(...nodes); }
  }
  return out;
}
export function chatPage() {
  const acts = activities(), rows = timeline(cards(), acts), d = dispatchCard();
  const live = acts.some(a => a.state === "working");
  const hidden = S.all ? 0 : Math.max(0, rows.length - KEEP);
  const asks = d && asking(d);
  const silent = d && !asks && !["pending", "received"].includes(d.stage) && S.acts.has(d.id) && !spoken(S.acts.get(d.id));
  return box("div", "column stream",
    hidden ? btn("earlier", tr("earlier", {n: num(hidden)}), () => { S.all = true; paint(); }, {cls: "ghost small center"}) : null,
    ...flow(rows.slice(hidden)),
    silent ? box("section", "stand-in", box("div", "row event", icon("terminal"), el("span", tr("terminalInstead"), "words"), toTerminal(d)),
      S.terminal ? box("div", "screen", terminalLines(S.terminal, 16)) : null) : null,
    // One card for each program that asks, whichever of them is selected.
    ...dispatches().filter(asking).map(waiting), asks ? null : tail(live, d));
}
export function terminalTab() {
  const d = dispatchCard(), all = dispatches();
  if (!d) return [box("div", "blank", icon("terminal"), hint(tr("noOutput")))];
  const t = S.terminal, place = typeof t?.address === "string" ? t.address : "";
  return [
    all.length > 1 ? box("div", "picks", ...all.map(c => btn("term-" + c.id, strings(seatName(c.seat), tr(c.role), tr("round", {n: num(c.gen)}), earlier(c)), () => show("task", {dispatch: c.id}), {cls: "pick", on: c.id === d.id}))) : null,
    box("div", "console-top", avatar(d.seat), name(d.seat), earlierTag(d), el("span", strings(tr("term_" + (t?.state ?? "unknown")), t?.at ? date(t.at) : ""), "small"),
      t?.truncated ? el("span", tr("truncated"), "small") : null, ...dispatchButtons(d, false)),
    inlineIssue(key("open", d.id)), inlineIssue(key("send", d.id)),
    join(el("p", null, "place small"), place ? phrase("readOnlyAt", {app: backend(), name: el("code", place)}) : tr("terminalReadOnly")),
    box("div", "screen", terminalLines(t))];
}
