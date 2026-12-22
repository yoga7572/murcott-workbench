// What the host itself found when it ran the dispatched commands. A seat's report is shown elsewhere, under its own name.
import {S, tr, num, count, clock, tookExactly, cards, list, shortSHA, can, key, phrase} from "./state.mjs";
import {el, box, btn, hint, icon, fold, spin} from "./bits.mjs";
import {checkCounts} from "./model.mjs";
import {taskURL} from "./net.mjs";
import {inlineWrite, inlineIssue, busy, canWrite} from "./forms.mjs";

const LOOK = {passed: ["done", "good"], failed: ["failed", "bad"], skipped: ["alert", "needs"]};
export const checkIcon = state => ["queued", "running"].includes(state) ? spin() : icon(...LOOK[state] ?? ["pending", "faint"]);
const card = ck => cards().find(c => c.type === "check" && c.id === ck?.ref);
// One short answer for a candidate. Anything the host did not finish is never "passed".
export function checkWord(ck) {
  const state = ck?.state ?? "none", total = list(ck?.commands).length;
  if (state === "running") return tr("check_running", {n: num(Math.min(total, (ck.done ?? 0) + 1)), total: num(total)});
  if (state === "failed") { const n = checkCounts(card(ck)?.results); return tr("check_failed", {n: num(n.failed), total: num(n.total)}); }
  return tr("check_" + state);
}
// "2 commands, 41s", only for a run that ended.
export function checkTook(ck) {
  const r = ["passed", "failed"].includes(ck?.state) ? list(card(ck)?.results) : [];
  return r.length ? count("checksTook", r.length) + tr("comma") + tookExactly(r.reduce((n, x) => n + x.ms, 0)) : null;
}
export const checkTone = state => LOOK[state]?.[1] ?? "";
function result(r, k) {
  const good = r.exit === 0 && !r.timeout;
  const word = r.timeout ? tr("timedOut") : r.signal ? tr("endedBy", {signal: r.signal}) : tr("exitCode", {n: String(r.exit)});
  return fold(k, "check" + (good ? "" : " bad"), [icon(good ? "check" : "close", good ? "good" : "bad"), el("span", r.command, "what mono"),
    box("span", "side", el("span", word, "small " + (good ? "" : "bad")), el("span", tookExactly(r.ms), "small"))],
  box("div", "output", String(r.command).length > 50 || String(r.command).includes("\n") ? el("pre", r.command, "mono full") : null,
    r.tail ? el("pre", r.tail, "mono") : hint(tr("printedNothing")),
    box("p", "small sum", el("span", tr(r.bytes > new TextEncoder().encode(r.tail).length ? "outputCut" : "outputAll", {n: num(r.bytes)})), el("code", "SHA-256 " + r.sha256))));
}
// What the host will run once the agent reports, named before the work is handed over.
export function checkPlan(plan) {
  const commands = list(plan?.commands), auto = plan?.auto !== false; if (!commands.length) return null;
  const n = box("div", "plan", el("p", tr(auto ? "planAuto" : "planManual"), "small"), box("ul", "", ...commands.map(c => box("li", "", el("code", c)))));
  n.dataset.key = "check-plan"; return n;
}
const staleTag = c => c.stale ? el("span", tr("stale_" + c.stale), "badge") : null;
const body = c => c.state === "skipped" ? el("p", tr("skip_" + (c.reason ?? "host_error")), "small") : list(c.results).map((r, i) => result(r, c.id + "-" + i));
// The card in the conversation: whose run, which commit, and every command.
export function checkCard(c) {
  const state = LOOK[c.state] ? c.state : "skipped", [i, tone] = LOOK[state];
  const n = box("article", "checked" + (c.stale ? " stale" : ""),
    box("div", "checked-top", icon(i, c.stale ? "faint" : tone), box("span", "words", phrase("evCheck_" + state, {cand: el("code", shortSHA(c.cand))})), staleTag(c), el("time", clock(c.at), "small")),
    ...[body(c)].flat());
  n.dataset.key = n.dataset.ref = c.id; n.tabIndex = -1; return n;
}
// The same in the review panel, also before anything ran.
export function checkPanel(c) {
  const ck = c.checks, last = card(ck), k = key("check", c.id), w = busy(k), waiting = ["queued", "running"].includes(ck?.state);
  const run = can(c, "check") ? btn(k, tr(w?.busy ? "busy" : w?.retry ? "retry" : last ? "runAgain" : "runChecks"),
    () => inlineWrite(k, taskURL(S.task) + "/check", {cand: c.cand}), {cls: "small", off: !canWrite() || !!w?.busy}) : null;
  const plan = () => list(ck?.commands).map((cmd, i) => { const n = box("div", "row check", icon("pending", "faint"), el("span", cmd, "what mono")); n.dataset.key = "plan-" + i; return n; });
  return [run, box("p", "small", checkIcon(ck?.state), el("span", checkWord(ck), checkTone(ck?.state)), el("code", shortSHA(c.cand)),
    last && !waiting ? el("span", tr("byHost")) : null, last && !waiting ? staleTag(last) : null),
  ...(waiting || !last ? plan() : [body(last)].flat()), inlineIssue(k)];
}
