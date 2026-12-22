// Everything that changes the ledger: one id per request, the same id on a retry.
import {S, $, tr, words, refusal, cards, seat, list, can, mayDo, shortSHA, key, count} from "./state.mjs";
import {el, join, box, btn, icon} from "./bits.mjs";
import {children} from "./dom.mjs";
import {checkWord, checkTone, checkPlan} from "./checks.mjs";
import {counterReview, newCounters, verdictAction} from "./model.mjs";
import {api, writes, segment, taskURL, invalidate, paint, refresh, requireLogin} from "./net.mjs";

const refused = err => err.status === 413 && err.code !== "packet_too_large" ? "long" : refusal(err.code, err.detail, err.why || "HTTP " + err.status);

export const canWrite = () => S.auth && navigator.onLine && !S.error;
export const busy = k => S.inline.get(k);
export function inlineIssue(k) {
  const w = S.inline.get(k); if (!w?.issue) return null;
  const n = el("p", words(w.issue), "issue"); n.setAttribute("role", "alert"); return n;
}
export async function inlineWrite(k, url, body, {clear, done, send = api} = {}) {
  const w = S.inline.get(k) || {};
  if (w.busy) return;
  S.inline.set(k, w); w.busy = true; w.issue = ""; w.ask = null; paint();
  try {
    const retry = w.retry, result = await writes.write(k, retry?.url ?? url, retry?.body ?? body, send);
    S.inline.delete(k); clear?.(); done?.(result); invalidate();
  } catch (err) {
    if (!err.definite) { w.retry ||= {url, body}; w.issue = err.code ? refused(err) : "retrySame"; }
    else if (err.status === 401) { w.retry = null; w.issue = "session"; requireLogin("session"); }
    else if (err.code === "ignored_files" && err.detail?.n > 0) { w.retry = null; w.ask = err.detail; }
    else { w.retry = null; w.issue = refused(err); refresh(); }
  } finally { w.busy = false; paint(); }
}
// Files Git ignores go to the recycle area with the folder. The host counts them and refuses until that number comes back.
export function releaseAsk(ref) {
  const k = key("release", ref), w = S.inline.get(k), ask = w?.ask; if (!ask) return null;
  const n = box("div", "confirm", el("p", count("releaseAsk", ask.n)), el("code", ask.path),
    box("div", "actions", btn("yes-" + k, count("releaseYes", ask.n), () => inlineWrite(k, releaseURL(ref), {ignored: ask.n}), {cls: "small", off: !canWrite() || !!w.busy}),
      btn("no-" + k, tr("cancel"), () => { S.inline.delete(k); paint(); }, {cls: "ghost small", off: !!w.busy})));
  n.setAttribute("role", "alert"); return n;
}
const releaseURL = ref => "/ui/dispatch/" + segment(ref) + "/release";

export const isJudge = e => ["PASS", "FAIL"].includes(e?.op);
const failing = c => c?.checks?.state === "failed";
// `main` is false where the same verdict stands in the panel beside it.
export const judgeButtons = (c, rv, main = true) => (rv.seen.length || failing(c) ? ["FAIL", "PASS"] : ["PASS", "FAIL"]).filter(op => can(c, op)).map(op => {
  const v = verdictAction(rv.seen.length > 0, op, failing(c));
  return btn(key(op, c.id), tr(v.label), () => openForm(op, c), {cls: main && v.primary ? "go" : "", off: !canWrite()});
});
export function counterRow(r, fresh, go, gone) {
  const at = r.path ? r.path + (r.line != null ? ":" + r.line : "") : "";
  return join(el("article", null, "counter" + (fresh ? " new" : "") + (r.open === false ? " closed" : ""), r.id),
    icon(r.open === false ? "done" : "counter", r.open === false ? "good" : "needs"),
    box("div", "", el("p", r.text), box("p", "small", el("span", tr(fresh ? "new" : r.open === false ? "resolved" : "unresolved")),
      at ? go ? btn("at-" + r.id, at, go, {cls: "link mono"}) : el("code", at) : null), gone ? el("p", tr(gone), "small") : null));
}

const title = e => tr(e.op === "counter" ? "addCounter" : isJudge(e) ? e.op : "form_" + e.op);
function allowed(e) {
  if (!canWrite() || e.task !== S.task || S.detail?.task?.id !== S.task) return false;
  if (e.op === "dispatch") return mayDo("dispatch");
  const c = cards().find(x => x.id === e.card);
  return c && can(c, e.op) && c.cand === e.cand;
}
const fields = () => [...$("fields").querySelectorAll("[name]")];
const values = () => Object.fromEntries(fields().map(n => [n.name, n.value]));
export function saveDraft() { if (S.edit && S.edit.op !== "login") S.drafts.set(S.edit.key, values()); }
export function showIssue(k) { if (S.edit) S.edit.issue = k; $("formIssue").textContent = k ? words(k) : ""; }
export function dismiss(force = false) {
  if (!S.edit || !force && (S.edit.busy || S.edit.op === "login")) return;
  saveDraft(); $("editor").close(); S.edit = null; $("fields").replaceChildren(); $("review").replaceChildren(); showIssue("");
}
export function openForm(op, c, extra = {}) {
  if (S.edit) return;
  const k = key(op, op === "login" ? "" : S.task, c?.id);
  const e = {op, key: k, task: S.task, card: c?.id, cand: c?.cand, busy: false, issue: "", seen: null, judged: undefined};
  S.edit = e; $("fields").replaceChildren(); $("review").replaceChildren(); $("formIssue").textContent = "";
  $("editor").dataset.op = op;
  const old = S.drafts.get(k) || {};
  function field(name, label, {choices, value = "", multi = false, optional = false, secret = false} = {}) {
    const n = el(choices ? "select" : multi ? "textarea" : "input"); n.name = name;
    if (choices) for (const [v, text] of choices) { const o = el("option", text); o.value = v; n.append(o); }
    else if (multi) n.rows = 3;
    else { n.type = secret ? "password" : "text"; if (secret) { n.autocomplete = "off"; n.spellcheck = false; } }
    n.required = !optional;
    const was = Object.hasOwn(old, name) ? old[name] : value;
    n.value = choices && !choices.some(x => x[0] === was) ? choices[0]?.[0] ?? "" : was;
    const t = el("span", tr(label)); t.dataset.translate = label;
    $("fields").append(join(el("label"), t, choices ? box("span", "select", n, icon("chevron")) : n)); return n;
  }
  if (op === "login") field("code", "loginCode", {secret: true});
  if (op === "dispatch") {
    field("seat", "agent", {choices: list(S.state?.seats).filter(s => s.name).map(s => [s.id, s.name])});
    field("role", "role", {choices: [["dev", tr("dev")], ["review", tr("review")]]});
    field("target", "target", {optional: true, choices: [["", "—"], ...cards().filter(x => x.type === "candidate").map(x => [x.cand, shortSHA(x.cand)])]});
  }
  if (op === "counter") {
    field("text", "counterText", {multi: true}); field("path", "path", {value: extra.path || "", optional: true});
    field("line", "line", {optional: true}).inputMode = "numeric";
  }
  if (isJudge(e)) field("text", op === "PASS" ? "noteOptional" : "reason", {multi: true, optional: op === "PASS"});
  if (S.pendingUI.has(k)) showIssue("retrySame");
  $("editor").showModal(); refreshReview(); (fields()[0] || $("cancel")).focus();
}
export function refreshReview() {
  const e = S.edit; if (!e) return;
  $("formTitle").textContent = title(e);
  for (const label of $("fields").querySelectorAll("[data-translate]")) label.textContent = tr(label.dataset.translate);
  $("submit").textContent = tr(e.op === "counter" ? "add" : "form_do_" + e.op);
  $("submit").classList.add("go");
  const saved = S.pendingUI.get(e.key);
  $("fields").disabled = e.busy || !!saved; $("cancel").disabled = e.busy; $("cancel").hidden = e.op === "login";
  let ok = e.op === "login" || allowed(e);
  if (isJudge(e)) {
    const c = cards().find(x => x.id === e.card), here = c && c.cand === e.cand && e.task === S.task;
    const rv = here ? counterReview(cards(), c) : {rows: [], seen: [], complete: false};
    const id = key(e.task, e.cand), added = e.seen ? newCounters(e.seen, rv.seen) : [], judged = here ? c.judged ?? null : null;
    if (e.busy || saved) {} // our own write may already be in the ledger; its answer decides
    else if (added.length) { S.fresh.set(id, [...new Set([...(S.fresh.get(id) || []), ...added])]); showIssue("changed"); }
    else if (e.judged !== undefined && here && e.judged !== judged) showIssue("judgedChanged");
    // What the owner decides on is what is on screen now: the open counterexamples and the last verdict.
    e.seen = rv.seen.slice(); if (here) e.judged = judged;
    ok = ok && rv.complete;
    const ids = S.fresh.get(id) || [], last = judged && cards().find(x => x.id === judged);
    children($("review"), [box("p", "small", el("code", shortSHA(e.cand)), el("span", rv.complete ? rv.seen.length ? count("openCount", rv.seen.length) : tr("noCounter") : tr("incomplete"))),
      here ? box("p", "small", el("span", tr("hostChecks")), el("span", checkWord(c.checks), checkTone(c.checks?.state))) : null,
      here && c.verdict ? box("p", "small", el("span", tr("lastVerdict", {verdict: tr("verdict_" + c.verdict)})), last?.text && last.text !== last.verdict ? el("span", last.text) : null) : null,
      ...rv.rows.map(r => counterRow(r, ids.includes(r.id)))]);
    const v = verdictAction(rv.seen.length > 0, e.op, failing(c));
    $("submit").textContent = tr(v.label); $("submit").classList.toggle("go", v.primary);
  }
  if (e.op === "dispatch") children($("review"), [values().role === "review" ? null : checkPlan(S.state?.project?.checks)].filter(Boolean));
  // Only an already-issued, identical operation may be retried after a lost reply.
  // An uncertain judge retries the original seen. The host must deduplicate or reject it.
  $("submit").disabled = e.busy || !ok;
  $("cancel").textContent = tr("cancel");
  if (e.issue) $("formIssue").textContent = words(e.issue);
  if (saved) $("submit").textContent = tr("retry");
  if (!ok && !saved && !e.issue) showIssue(!navigator.onLine ? "offline" : S.error ? "readError" : "unavailable");
  else if (ok && ["unavailable", "readError", "offline"].includes(e.issue)) showIssue("");
}
function makeBody(e, v) {
  const local = code => { throw {code, local: true}; };
  if (fields().some(n => n.required && !n.value.trim())) local("needFields");
  if (e.op === "dispatch") {
    const target = cards().find(c => c.type === "candidate" && c.cand === v.target), by = seat(v.seat), author = target && seat(target.seat);
    if (!by || v.role === "review" && !target) local("needTarget");
    if (v.role === "review" && (by.id === target.seat || by.vendor && author?.vendor === by.vendor)) local("err_same_vendor");
    return {seat: v.seat, role: v.role, ...(v.role === "review" ? {target: v.target} : {}), start: true};
  }
  if (e.op === "counter") {
    const path = v.path.trim(), s = v.line.trim(), line = Number(s);
    if (s && (!path || !/^[1-9]\d*$/.test(s) || !Number.isSafeInteger(line))) local("needFields");
    return {cand: e.cand, text: v.text, ...(path ? {path} : {}), ...(s ? {line} : {})};
  }
  return {cand: e.cand, verdict: e.op, text: v.text, seen: e.seen.slice(), judged: e.judged ?? null};
}
$("fields").addEventListener("change", () => { if (S.edit?.op === "dispatch") refreshReview(); });
let composing = false, suppress = false;
const guard = () => { suppress = true; setTimeout(() => { suppress = false; }, 0); };
$("form").addEventListener("compositionstart", () => { composing = true; });
$("form").addEventListener("compositionend", () => { composing = false; guard(); });
$("form").addEventListener("keydown", ev => {
  if (ev.key !== "Enter") return;
  if (composing || ev.isComposing || ev.keyCode === 229) guard();
  else if (ev.target.tagName === "INPUT" && S.edit?.op !== "login") ev.preventDefault(); // Tab to the button; Enter in text never commits
});
$("form").onsubmit = async ev => {
  ev.preventDefault(); const e = S.edit;
  if (!e || e.busy || composing || suppress || $("submit").disabled) return;
  const v = values(); saveDraft(); let attempt;
  const clean = () => { dismiss(true); S.drafts.delete(e.key); };
  try {
    if (e.op === "login") {
      if (!v.code.trim()) { showIssue("needFields"); return; }
      e.busy = true; refreshReview(); await api("/ui/login", {code: v.code.trim()}); clean(); S.auth = true; invalidate(); return;
    }
    attempt = S.pendingUI.get(e.key);
    if (!attempt) {
      if (!allowed(e)) { showIssue("unavailable"); return; }
      attempt = {url: taskURL(e.task) + "/" + (isJudge(e) ? "judge" : e.op), body: makeBody(e, v)};
    }
    e.busy = true; showIssue(""); refreshReview();
    await writes.write(e.key, attempt.url, attempt.body, api);
    S.pendingUI.delete(e.key); clean(); invalidate();
  } catch (err) {
    if (e.op === "login") { if (fields()[0]) fields()[0].value = ""; showIssue([400, 401, 403].includes(err.status) ? "expired" : "readError"); }
    else if (err.local) showIssue(err.code);
    else if (!attempt) showIssue(refusal("rejected", {}, err.message));
    else if (!err.definite) { S.pendingUI.set(e.key, attempt); showIssue(err.code ? refused(err) : "retrySame"); }
    else {
      S.pendingUI.delete(e.key);
      if (err.status === 401) { e.busy = false; requireLogin("session"); return; }
      showIssue(refused(err));
      if (isJudge(e)) { // never sent again by itself: show what changed and let the owner decide
        const before = attempt.body.seen; await refresh();
        const c = S.edit === e && !S.error && cards().find(x => x.id === e.card);
        const added = c ? newCounters(before, counterReview(cards(), c).seen) : [];
        if (added.length) { S.fresh.set(key(e.task, e.cand), added); showIssue("changed"); paint(); }
      }
    }
  } finally { e.busy = false; if (S.edit === e) refreshReview(); }
};
$("cancel").onclick = () => dismiss();
$("editor").addEventListener("cancel", ev => { ev.preventDefault(); dismiss(); });
