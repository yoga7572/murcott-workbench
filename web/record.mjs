// What counts now, and every decision behind it.
import {S, tr, num, count, who, clock, phrase, cards, candidates, dispatches, present, shortSHA, flags, phone} from "./state.mjs";
import {el, box, btn, hint, icon, name} from "./bits.mjs";
import {counterReview} from "./model.mjs";
import {firstLine} from "./timeline.mjs";
import {show, paint} from "./net.mjs";

const mine = c => c.type === "judge" || c.type === "rule" || c.type === "counter" && c.by === "owner";
const kept = c => mine(c) || ["dispatch", "candidate", "receipt", "check", "counter"].includes(c.type);
export const records = () => cards().filter(S.ruled ? mine : kept).toReversed();
const round = cand => { const c = candidates().find(c => c.cand === cand); return typeof c?.gen === "number" ? num(c.gen) : shortSHA(cand); };
const sha = c => el("code", shortSHA(c.cand));
function line(c) {
  const by = c.by === "host" ? "" : el("strong", c.by === "owner" ? tr("you") : who(c.by));
  switch (c.type) {
    case "judge": return [c.verdict === "PASS" ? "done" : "returned", c.verdict === "PASS" ? "good" : "needs", phrase(c.verdict === "PASS" ? "recPass" : "recFail", {who: by, n: round(c.cand), cand: sha(c)}), c.text === c.verdict ? "" : c.text];
    case "rule": return ["rule", "", phrase("recRule", {who: by, n: num(c.rev)}), c.text];
    case "counter": return ["counter", c.open === false ? "good" : "needs", phrase("recCounter", {who: by, n: round(c.cand)}), c.text];
    case "dispatch": return ["send", "", phrase(c.role === "review" ? "evReview" : "evDispatch", {seat: name(c.seat), n: num(c.gen)}), ""];
    case "candidate": return ["commit", "", phrase("evCandidate", {seat: name(c.seat), cand: sha(c)}), c.note];
    case "receipt": return ["packet", "", phrase(c.work === "DONE" ? "evDone" : "evBlocked", {seat: name(c.seat ?? c.by)}), c.text];
    default: return ["terminal", c.state === "passed" ? "good" : c.state === "failed" ? "bad" : "needs", phrase("evCheck_" + (["passed", "failed"].includes(c.state) ? c.state : "skipped"), {cand: sha(c)}), ""];
  }
}
const inChat = (id, ref) => btn("chat-" + id, tr("seeInChat"), () => { if (phone.matches) S.sideOpen = false; show("task", {ref}); }, {cls: "link"});
function row(c) {
  const [i, tone, words, text] = line(c);
  const sign = c.unsigned === true ? tr("unsigned") : c.unsigned === false ? tr("signedBy", {device: c.device ?? tr("unknown")}) : null;
  const n = box("div", "log-row", icon(i, tone), box("div", "", box("p", "", ...words), present(text) ? el("blockquote", firstLine(text, 400)) : null,
    box("p", "small", el("time", clock(c.at)), c.type === "counter" && present(c.path) ? el("code", c.path.split("/").at(-1) + (c.line ? ":" + c.line : "")) : null,
      c.type === "counter" ? el("span", tr(c.open === false ? "resolved" : "unresolved")) : null, sign ? box("span", "sign", icon("pen"), el("span", sign)) : null, inChat(c.id, c.id))));
  n.dataset.key = "log-" + c.id; return n;
}
const part = (title, extra, ...nodes) => box("section", "part", box("div", "part-top", el("h2", title), extra), ...nodes);
export function recordTab() {
  if (!S.detail) return [hint(tr("loading"))];
  const all = cards(), rule = all.findLast(c => c.type === "rule"), c = candidates().at(-1), dev = dispatches().findLast(d => d.role !== "review" && d.stage !== "replaced");
  const gen = dev?.gen ?? c?.gen, sameRound = c && c.gen === gen, open = c ? counterReview(all, c).seen.length : 0, notes = flags(S.task), rows = records();
  const now = [rule ? [tr("acceptance"), tr("ruleIs", {n: num(rule.rev), text: firstLine(rule.text, 200)})] : null,
    typeof gen === "number" ? [tr("round", {n: num(gen)}), sameRound && c.verdict ? tr("verdict_" + c.verdict) : sameRound && c.receipt ? tr("undecided") : tr("stage_" + (dev?.stage ?? "unknown")), sameRound && c.receipt && c.verdict !== "PASS" ? "needs" : ""] : null,
    c ? [tr("counters"), open ? count("openCount", open) : tr("noCounter")] : null].filter(Boolean);
  const rulings = all.filter(x => x.type === "judge" || x.type === "rule"), modes = box("div", "segment", btn("rec-mine", tr("recMine"), () => { S.ruled = true; paint(); }, {on: S.ruled}), btn("rec-all", tr("recAll"), () => { S.ruled = false; paint(); }, {on: !S.ruled}));
  modes.setAttribute("role", "group");
  return [S.detail.task.devices === 0 && rulings.length && rulings.every(x => x.unsigned === true) ? box("p", "tellme", el("strong", tr("noneSigned")), el("span", tr("noneSignedWhy"))) : null,
    now.length ? part(tr("countsNow"), null, box("dl", "now-box", ...now.map(([k, v, cls]) => box("div", "", el("dt", k), el("dd", v, cls))))) : null,
    notes.length ? part(tr("debrief"), el("span", num(notes.length), "count"), box("div", "log", ...notes.map(x => {
      const n = box("div", "log-row", icon("flag", "faint"), box("div", "", el("p", firstLine(x.text, 400) || tr("need_flag")), box("p", "small", inChat("flag-" + x.ref, x.ref)))); n.dataset.key = "flag-" + x.ref; return n; }))) : null,
    part(tr("decisions"), modes, rows.length ? box("div", "log", ...rows.map(row)) : hint(tr("noRecords")))];
}
