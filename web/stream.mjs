// The centre: one task as a conversation.
import {roomBeside} from "./split.mjs";
import {S, tr, has, backend, num, phrase, words, refusal, count, clock, ago, date, took, strings, present, cards, dispatches, dispatchCard, earlier, seatName, who, mayDo, can, list, shortSHA, key, mainPlace} from "./state.mjs";
import {el, join, box, btn, hint, icon, avatar, name, prose, spin, stats, said, fold} from "./bits.mjs";
import {counterReview} from "./model.mjs";
import {checkCard, checkWord, checkTone, checkPlan} from "./checks.mjs";
import {timeline, toolKind, toolCounts, firstLine} from "./timeline.mjs";
import {show, activities, spoken, taskURL, paint, segment, invalidate} from "./net.mjs";
import {inlineWrite, inlineIssue, releaseAsk, judgeButtons, busy, canWrite} from "./forms.mjs";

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
function head(row) {
  const t = el("span", row.live ? tr("workingFor", {t: took(Date.now() - row.from)}) : row.to > row.from + 999 ? tr("workedFor", {t: took(row.to - row.from)}) : "", "for");
  if (row.live) t.dataset.since = String(row.from);
  const n = box("div", "head", avatar(row.seat), name(row.seat), t, el("time", clock(row.from), "at"));
  n.dataset.key = row.id; return n;
}
function owner(c) {
  const kept = c.mode === "aside" && (c.delivery ?? "none") === "none";
  const state = kept ? tr("asideKept") : c.to && c.delivery ? c.delivery === "none" ? tr("recorded") : tr("delivery_" + c.delivery) : "";
  const n = box("article", "mine", box("div", "bubble", prose(c.text)),
    box("p", "meta", c.mode === "aside" ? el("span", tr("aside")) : null, el("time", clock(c.at)),
      present(state) ? el("span", strings(seatName(c.to), state), c.delivery === "unknown" ? "warn" : "") : null));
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
function dispatchEvent(c) {
  const acts = dispatchButtons(c), issues = [...["open", "send", "release"].map(op => inlineIssue(key(op, c.id))), releaseAsk(c.id)].filter(Boolean);
  const plan = checkPlan({commands: c.checks, auto: S.state?.project?.checks?.auto}), over = ["received", "replaced"].includes(c.stage);
  // Why it did not start, in full: the few words at the side have no room for what to do.
  if (c.fault && !has("fault_" + c.fault) && !issues.length) issues.push(el("p", words(refusal(c.fault)), "issue"));
  return event(c, "send", phrase(c.role === "review" ? "evReview" : "evDispatch", {seat: name(c.seat)}),
    {side: earlier(c) ? box("span", "side", earlierTag(c), dispatchState(c)) : dispatchState(c), inside: over ? plan : null, below: [acts.length || issues.length ? box("div", "after", ...acts, ...issues) : null, over ? null : plan].filter(Boolean)});
}
export const waitsForOwner = c => !c.verdict && (can(c, "PASS") || can(c, "FAIL"));
function candidateRow(c) {
  const rv = counterReview(cards(), c), open = rv.seen.length;
  const see = () => show("task", {task: S.task, cand: c.cand, side: "review", ...(roomBeside() ? {wide: true} : {})});
  if (!waitsForOwner(c)) return event(c, "commit", phrase("evCandidate", {seat: name(c.seat), cand: el("code", shortSHA(c.cand))}),
    {text: c.note, side: box("span", "side", stats(c), btn("see-" + c.id, tr("viewChanges"), see, {cls: "link"}))});
  const n = box("article", "decide",
    box("div", "decide-top", icon("decide", "needs"), el("strong", tr("waitsForYou")), el("code", shortSHA(c.cand)), el("time", ago(c.at), "small")),
    present(c.note) ? prose(c.note) : null,
    box("dl", "facts",
      el("dt", tr("changes")), box("dd", "", el("span", c.files == null ? tr("unknown") : count("fileCount", c.files)), stats(c)),
      el("dt", tr("hostChecks")), el("dd", checkWord(c.checks), checkTone(c.checks?.state)),
      el("dt", tr("receipt")), el("dd", c.receipt ? strings(tr("work_" + c.receipt.work), firstLine(c.receipt.text, 160)) : tr("noReceipt")),
      el("dt", tr("counters")), el("dd", rv.complete ? open ? count("openCount", open) : tr("noCounter") : tr("incomplete"), open ? "needs" : "")),
    box("div", "actions", ...(rv.complete ? judgeButtons(c, rv, mainPlace() === c.id) : []), btn("see-" + c.id, tr("viewChanges"), see, {i: "review", cls: "ghost"})));
  n.dataset.key = n.dataset.ref = c.id; n.tabIndex = -1; return n;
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
    case "judge": return event(c, c.verdict === "PASS" ? "done" : "returned", phrase(c.verdict === "PASS" ? "evPass" : "evFail", {cand: el("code", shortSHA(c.cand))}),
      {text: c.text === c.verdict ? "" : c.text, side: c.unsigned === true ? el("span", tr("unsigned"), "small") : null, cls: c.verdict === "PASS" ? "good" : "warn"});
    case "question": return event(c, "alert", phrase("evQuestion", {seat: name(c.by)}), {text: c.text, cls: c.open ? "needs" : ""});
    default: return event(c, "packet", [], {text: c.text ?? ""});
  }
}
function rowNode(row) {
  switch (row.type) {
    case "head": return head(row);
    case "text": { const n = prose(row.text, "says"); n.dataset.key = row.id; if (row.ref) { n.dataset.ref = row.ref; n.tabIndex = -1; } return n; }
    case "tools": return tools(row);
    case "owner": return owner(row.card);
    case "packet": return fold(row.id, "event", [icon("packet"), el("span", tr("packetSent"), "words")], el("pre", row.text, "mono output"));
    default: return card(row.card);
  }
}
// Nothing runs yet: one press gives the task to an agent.
function handOver(why) {
  const k = key("hand", S.task), w = busy(k), url = taskURL(S.task) + "/dispatch";
  return box("section", "hand", el("p", tr(why)), checkPlan(S.state?.project?.checks),
    box("div", "picks", ...list(S.state?.seats).filter(s => s.name).map(s => {
      const b = btn("hand-" + s.id, s.name, () => inlineWrite(k, url, {seat: s.id, role: "dev", start: true}),
        {cls: "pick", off: !canWrite() || !!w?.busy || !!w?.retry && w.retry.body.seat !== s.id});
      b.prepend(avatar(s.id)); return b;
    }), w?.busy ? spin() : null), inlineIssue(k));
}
const asking = d => d.waiting === "answer" || S.acts.get(d.id)?.state === "waiting" || d.fault === "awaiting_answer";
// The question lives in the real terminal; this page can only show it and say where it is.
function waiting(d) {
  const mine = S.terminal?.dispatch === d.id ? S.terminal : null, at = mine?.address, app = el("strong", backend());
  const n = box("section", "decide ask", box("div", "decide-top", icon("alert", "needs"), join(el("strong"), phrase("waitsInTerminal", {seat: seatName(d.seat) || tr("someAgent")})), earlierTag(d), toTerminal(d)),
    list(mine?.lines).length ? box("div", "screen", terminalLines(mine, 10)) : null,
    join(el("p"), phrase(at ? "answerAt" : "answerThere", {app, name: el("code", at || d.seat + "-")})));
  n.dataset.key = "ask-" + d.id; return n;
}
const toTerminal = d => btn("to-terminal-" + d.id, tr("terminal"), () => show("task", {dispatch: d.id, mode: "terminal"}), {cls: "link"});
function tail(live, d) {
  if (!d) return mayDo("dispatch") ? handOver("handTo") : null;
  // Returned or blocked work goes nowhere by itself either.
  const dev = dispatches().findLast(c => c.role === "dev" && c.stage !== "replaced");
  if (dev?.stage === "received" && mayDo("dispatch")) {
    const last = cards().slice(cards().indexOf(dev)).findLast(c => c.type === "candidate" && c.seat === dev.seat);
    if (last?.verdict === "FAIL") return handOver("handAgain");
    if (!last || !last.verdict && last.receipt?.work === "BLOCKED") return handOver("handBlocked");
  }
  return live ? box("div", "row now", spin(), el("span", tr("working"))) : null;
}
function terminalLines(t, short) {
  const lines = list(t?.lines);
  return lines.length ? el("pre", (short ? lines.slice(-short) : lines).join("\n"), "mono", "terminal-text") : hint(tr("noOutput"));
}
export function chatPage() {
  const acts = activities(), rows = timeline(cards(), acts), d = dispatchCard();
  const live = acts.some(a => a.state === "working");
  const hidden = S.all ? 0 : Math.max(0, rows.length - KEEP);
  const asks = d && asking(d);
  const silent = d && !asks && !["pending", "received"].includes(d.stage) && S.acts.has(d.id) && !spoken(S.acts.get(d.id));
  return box("div", "column stream",
    hidden ? btn("earlier", tr("earlier", {n: num(hidden)}), () => { S.all = true; paint(); }, {cls: "ghost small center"}) : null,
    ...rows.slice(hidden).map(rowNode).flat(),
    silent ? box("section", "stand-in", box("div", "row event", icon("terminal"), el("span", tr("terminalInstead"), "words"), toTerminal(d)),
      S.terminal ? box("div", "screen", terminalLines(S.terminal, 16)) : null) : null,
    // One card for each program that asks, whichever of them is selected.
    ...dispatches().filter(asking).map(waiting), asks ? null : tail(live, d));
}
export function terminalPage() {
  const d = dispatchCard(), all = dispatches();
  if (!d) return box("div", "column", hint(tr("noOutput")));
  const t = S.terminal, place = typeof t?.address === "string" ? t.address : "";
  return box("div", "console",
    box("div", "console-top", avatar(d.seat), name(d.seat), earlierTag(d), el("span", strings(tr("term_" + (t?.state ?? "unknown")), t?.at ? date(t.at) : ""), "small"),
      t?.truncated ? el("span", tr("truncated"), "small") : null, ...dispatchButtons(d)),
    place ? box("p", "place small", el("span", tr("placeIn", {name: backend()})), el("code", place)) : null,
    all.length > 1 ? box("div", "picks", ...all.map(c => btn("term-" + c.id, strings(seatName(c.seat), tr(c.role), tr("round", {n: num(c.gen)}), earlier(c)), () => show("task", {dispatch: c.id}), {cls: "pick", on: c.id === d.id}))) : null,
    inlineIssue(key("open", d.id)), inlineIssue(key("send", d.id)),
    box("div", "screen", terminalLines(t)), hint(tr("terminalReadOnly")));
}
