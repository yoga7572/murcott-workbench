// The real page, from index.html to the worker, against the sample answers of the host.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import en from "../web/en.mjs";
import {openPage} from "./web-dom.mjs";

const sample = n => JSON.parse(readFileSync(new URL("./ui-v1/" + n + ".json", import.meta.url), "utf8"));
const host = {state: sample("state"), task: sample("task"), diff: sample("diff"), activity: sample("activity"), terminal: sample("terminal")};
host.state.tasks = [host.state.tasks[0]];
host.task.cards.splice(2, 0, {...host.task.cards[0], id: "ask1", text: "q", to: "claude", mode: "aside", delivery: "none"});
const card = id => host.task.cards.find(c => c.id === id);
Object.assign(card("x1"), {path: "core/murcott.mjs", line: 92}); // in the sample's changes
const page = await openPage(url => {
  if (url === "/ui/state") return host.state;
  if (url === "/ui/tasks/T1") return host.task;
  if (url.startsWith("/ui/tasks/T1/diff")) return host.diff;
  if (url.startsWith("/ui/tasks/T1/activity")) return url.includes("d2") ? {...host.activity, dispatch: "d2", seat: "codex", state: "waiting", items: [], more: false} : {...host.activity, dispatch: "d1", more: false};
  if (url.startsWith("/ui/tasks/T1/terminal")) return {...host.terminal, dispatch: url.split("dispatch=")[1]};
});
const {S} = await import("../web/state.mjs"), {invalidate, paint} = await import("../web/net.mjs");
const {counterReview} = await import("../web/model.mjs");
const $ = s => page.root.querySelector(s), all = s => page.root.querySelectorAll(s);
const reload = async () => { const at = S.last; invalidate(); await page.settle(() => !S.loading && S.last !== at); await new Promise(r => setImmediate(r)); };
await page.settle(() => S.detail && S.diff && !S.loading, "first view");

test("the host's result and the agent's report stand side by side under their own names", async () => {
  const facts = Object.fromEntries($(".facts").childNodes.map((n, i, a) => i % 2 ? null : [n.textContent, a[i + 1].textContent]).filter(Boolean));
  assert.equal(facts["Host checks"], "1 of 1 failed");
  assert.equal(facts["Agent’s own report"], "Done · tests 84 pass 83 fail 1");
  const row = $(".checked"); assert.match(row.textContent, /The host ran the checks on 6be4131: failed/);
  assert.match(row.textContent, /node --test/); assert.match(row.textContent, /exit 1/);
  const parts = Object.fromEntries(all("#sideBody .part").map(n => [n.querySelector("h2").textContent, n.textContent]));
  assert.match(parts["Host checks"], /1 of 1 failed.*6be4131.*run by the host.*node --test.*exit 1/s);
  assert.match(parts["Agent’s own report"], /tests 84 pass 83 fail 1/); assert.doesNotMatch(parts["Agent’s own report"], /run by the host/);
});
test("without a run of the host's nothing says passed, whatever the agent reports", async () => {
  const c = card("cand1"), was = c.checks, at = host.task.cards.findIndex(x => x.id === "check1"), [check] = host.task.cards.splice(at, 1);
  c.receipt.text = "all checks passed";
  for (const [state, word] of [["none", "Not run yet"], ["queued", "Waiting to run"], ["running", "Running 1 of 1"], ["undeclared", "This work was handed over without commands to check"], ["skipped", "Not run"], ["something new", "Unknown"]]) {
    c.checks = {state, done: 0, ref: null, commands: ["node --test"]}; await reload();
    const facts = $(".facts").childNodes, value = facts[facts.findIndex(n => n.textContent === "Host checks") + 1];
    assert.equal(value.textContent, word); assert.equal(value.classList.contains("good"), false, state); assert.equal(all("#sideBody .checks .good").length, 0, state);
  }
  c.checks = was; c.receipt.text = "tests 84 pass 83 fail 1"; host.task.cards.splice(at, 0, check); await reload();
});
test("output with markup is text; an old result says so", async () => {
  const k = card("check1"), r = k.results[0], was = r.tail, markup = "<img src=x onerror=alert(1)></script><b>&amp;";
  r.tail = markup; k.stale = "replaced"; await reload();
  const shown = [...all(".checked pre"), ...all("#sideBody .checks pre")].filter(n => n.textContent === markup);
  assert.equal(shown.length, 2); for (const n of shown) assert.deepEqual(n.childNodes.map(c => c.nodeName), ["#text"]);
  assert.equal(all("img").length, 1, "only the page's own mark"); assert.match($(".checked").textContent, /Earlier commit/);
  r.tail = was; k.stale = null; await reload();
});
test("a view has one main button", async () => {
  const names = () => page.mains().map(n => n.textContent || n.id);
  assert.deepEqual(names(), ["Return"], "the panel has it, the card does not"); assert.ok($("#judgeDock").querySelector(".go"));
  await page.click($('[data-key="side-close"]')); assert.deepEqual(names(), ["Return"]); assert.ok($(".decide").querySelector(".go"), "alone, the card has it");
  $("#chatText").value = "words"; for (const f of $("#chatText").listeners.input) f(); assert.deepEqual(names(), ["Return"], "also while writing");
  // Work that waits to be opened, below a candidate that waits.
  host.task.cards.push({...card("d1"), id: "d9", gen: 3, stage: "pending", actions: ["open", "send"]}); await reload(); assert.deepEqual(names(), ["Return"]);
  const c = card("cand1"), actions = c.actions; c.actions = []; await reload(); assert.equal(names().length, 1); assert.ok($(".after").querySelector(".go"));
  host.task.cards.pop(); await reload(); assert.deepEqual(page.mains().map(n => n.id), ["chatSend"], "else the composer");
  $("#chatText").value = ""; for (const f of $("#chatText").listeners.input) f();
  c.actions = actions; S.sideOpen = true; S.side = "review"; await reload();
});
test("an unknown state of a counterexample counts as unresolved, in the panel and in the code", async () => {
  const x = card("x1");
  for (const open of [undefined, null, "later"]) {
    x.open = open; await reload(); await page.settle(() => $('[data-key="x1"]'));
    const row = all("#sideBody .counter").find(n => n.dataset.key === "x1");
    assert.equal(row.querySelector(".small").firstChild.textContent, en.unresolved); assert.equal(row.classList.contains("closed"), false);
    const note = $('[data-note="x1"]'); assert.equal(note.querySelector("strong").textContent, en.unresolved); assert.equal(note.classList.contains("closed"), false);
  }
  x.open = false; await reload(); assert.equal($('[data-note="x1"]').querySelector("strong").textContent, en.resolved); assert.equal(all("#sideBody .counter")[0].classList.contains("closed"), true); assert.deepEqual(counterReview(host.task.cards, card("cand1")).seen, []);
  x.open = true; await reload();
});
test("choosing a file beside the code brings that file into view, once", async () => {
  await page.click($('[data-key="wide"]')); await page.settle(() => $('#changes [data-key="file1"]'));
  await page.click($('#sideBody [data-key="file1"]')); await page.settle(() => S.diff.index === 1 && !S.jump);
  const head = $('#changes [data-key="file1"]'); assert.equal(head.scrolled, 1); assert.equal(head.getAttribute("aria-expanded"), "true");
  paint(); assert.equal(head.scrolled, 1, "a repaint does not pull the reader back");
  await page.click($('#sideBody [data-key="file0"]')); await page.settle(() => S.diff.index === 0 && !S.jump); assert.equal($('#changes [data-key="file0"]').scrolled, 1);
  await page.click($('[data-key="wide-close"]'));
});
test("in a narrow window the panel does not lie over the changes", async () => {
  page.resize(900); S.sideOpen = true; S.side = "review"; S.wide = false; await reload(); assert.equal($("#sideBody").childNodes.length > 0, true);
  await page.click($('[data-key="wide"]')); await page.settle(() => $("#changes").childNodes.length);
  assert.equal(S.sideOpen, false); assert.equal(document.body.dataset.side, "closed"); assert.equal($("#changes").hidden, false);
  S.sideOpen = true; paint(); await page.click($('#sideBody [data-key="file1"]')); await page.settle(() => S.diff.index === 1);
  assert.equal(document.body.dataset.side, "closed", "the same after choosing a file");
  // With room for both, choosing a file leaves the list where it is.
  page.resize(1440); S.sideOpen = true; await reload(); await page.click($('#sideBody [data-key="file0"]')); assert.equal(document.body.dataset.side, "open");
  await page.click($('[data-key="wide-close"]'));
});
test("the words about where a side question goes are never cut; a phone's switch is 44px", async () => {
  $("#chatMode").value = "aside"; $("#chatMode").onchange(); assert.match($("#chatWill").textContent, /^Recorded in this task, not sent to a terminal/);
  const css = readFileSync(new URL("../web/style.css", import.meta.url), "utf8"), rule = s => [...css.matchAll(new RegExp("(?:^|[}\\s])" + s.replace(/[.#]/g, "\\$&") + " \\{([^}]*)\\}", "g"))].map(m => m[1]);
  for (const r of rule("#chatWill")) assert.doesNotMatch(r, /nowrap|ellipsis|overflow: hidden/);
  assert.match(rule(".meta")[0], /flex-wrap: wrap/); 
  const phone = css.slice(css.indexOf("@media (max-width: 760px)")); assert.match(phone, /\.segment \.btn \{ min-height: 44px/); assert.match(phone, /\.modes \.btn \{ min-width: 44px/);
});
test("ages on the left follow the language", async () => {
  host.state.tasks[0].stage = "deciding"; for (const c of host.task.cards) c.at = new Date(Date.now() - 125000).toISOString();
  for (const x of host.activity.items) if (x.at) x.at = new Date(Date.now() - 125000).toISOString();
  S.acts.clear();
  for (const [locale, unit] of [["zh-Hant", "2分鐘"], ["zh-Hans", "2分钟"], ["en", "2m"]]) {
    host.state.locale = locale; await reload();
    const ages = all("#rail .age").map(n => n.textContent.replace(/\s/g, "")).filter(Boolean); assert.ok(ages.length); for (const x of ages) assert.equal(x, unit);
  }
});

test("needs you: every seat that waits has a row there and a card in its task", async () => {
  host.state.locale = "en"; await reload();
  const rows = () => all("#rail .need").map(n => n.dataset.key);
  assert.deepEqual(rows(), ["need-candidate-cand1", "need-answer-d2", "need-answer-d3"]);
  card("d1").waiting = "answer"; host.state.queues.decide.push({task: "T1", ref: "d1", text: null, kind: "answer"}); await reload();
  assert.ok(rows().includes("need-answer-d1"));
  const asks = all(".ask"); assert.deepEqual(asks.map(n => n.dataset.key), ["ask-d1", "ask-d2"]);
  // Only the terminal that was read is quoted, never one seat's screen under another's name.
  assert.deepEqual(asks.map(n => !!n.querySelector(".screen")), [false, true]);
  await page.click(all("#rail .need").find(n => n.dataset.key === "need-answer-d1")); await page.settle(() => S.dispatch === "d1" && !S.loading);
  card("d1").waiting = null; host.state.queues.decide.pop();
});
test("what is missing is said before work is handed over, with the command that repairs it", async () => {
  await reload(); const n = $(".setup"); assert.ok(n);
  assert.match(n.textContent, /Other users of this computer can open.*chmod 700 '\/Users\/me\/trees'.*Copy command/);
});
test("a refusal is shown with its reason; one without words shows what the host wrote", async () => {
  const {refusal, words} = await import("../web/state.mjs");
  assert.match(words(refusal("tree_in_use", {seat: "Codex"})), /^Codex is still busy/);
  assert.match(words(refusal("never_seen", undefined, "the disk is on fire")), /the disk is on fire/);
});
test("the commands the host will run stand on the dispatch and on a new task", async () => {
  const c = card("d1"); c.stage = "sent"; await reload();
  assert.match(all(".plan").map(n => n.textContent).join(), /When the agent reports, the host runs:node --test/);
  c.stage = "received"; S.view = "new"; await reload();
  assert.match(all(".plan").map(n => n.textContent).join(), /the host runs:node --test/); S.view = "task"; await reload();
});
test("releasing asks first when Git ignores files in the copy, and says how many go", async () => {
  const c = card("d1"), was = c.actions, sent = []; let left = 3;
  page.post(async (url, body) => {
    sent.push([url, body.ignored]);
    return body.ignored === left ? {status: 200, body: {dispatch: "d1"}} : {status: 409, body: {error: "x", code: "ignored_files", detail: {path: "/trees/a", n: left}}};
  });
  const k = JSON.stringify(["release", "d1"]), button = pre => all(".btn").find(n => n.dataset.key === pre + k), rests = () => page.settle(() => !S.inline.get(k)?.busy);
  c.actions = ["release"]; await reload(); assert.equal($(".confirm"), null);
  await page.click(button("")); await rests(); assert.match($(".confirm").textContent, /^3 files that Git ignores.*recycle area.*after 7 days.*\/trees\/aRelease with 3 filesCancel$/);
  assert.equal(button(""), undefined, "one question at a time"); assert.equal(all(".issue").filter(n => n.textContent).length, 0);
  await page.click(button("no-")); assert.equal($(".confirm"), null); assert.equal(sent.length, 1, "Cancel sends nothing");
  // The same question under Settings. The number is the host's, also when it grew meanwhile.
  host.state.worktrees = {used: 1, max: 5, held: [{task: "T1", ref: "d1", seat: "claude", release: true}]}; S.view = "settings"; await reload();
  await page.click(button("")); await rests(); left = 1; await page.click(button("yes-")); await rests();
  assert.match($(".confirm").textContent, /^1 file that Git ignores.*Release with 1 file/);
  await page.click(button("yes-")); await rests(); assert.equal($(".confirm"), null);
  assert.deepEqual(sent.map(s => s[1]), [undefined, undefined, 3, 1]); assert.equal(sent[0][0], "/ui/dispatch/d1/release");
  c.actions = was; S.view = "task"; page.post(null); await reload();
});
test("the recycle area names each folder with its source, time, size and place, and is emptied only after a yes", async () => {
  const k = JSON.stringify(["recycle"]), button = pre => all(".btn").find(n => n.dataset.key === pre + k), sent = [], [item] = host.state.recycle.items;
  page.post(async (url, body) => { sent.push([url, body.items]); return {status: 200, body: {emptied: 1}}; });
  S.view = "settings"; await reload(); const row = all(".setting").find(n => n.dataset.key === "recycled-" + item.id);
  for (const w of [host.state.tasks[0].title, "Codex", "Round 1", "48.2 MB", item.path, item.from, "Dec 22, 2026", "Dec 29, 2026"]) assert.ok(row.textContent.includes(w), w + " in " + row.textContent);
  await page.click(button("")); assert.match($(".confirm").textContent, /^1 folder will be deleted for good/); assert.equal(sent.length, 0);
  await page.click(button("no-")); assert.equal($(".confirm"), null); assert.equal(sent.length, 0, "Cancel sends nothing");
  await page.click(button("")); host.state.recycle.items = [item, {...item, id: "later"}]; await reload(); // came while the question stood
  await page.click(button("yes-")); await page.settle(() => !S.inline.get(k)); assert.deepEqual(sent, [["/ui/recycle/empty", [item.id]]], "only what was asked about");
  host.state.recycle.items = []; await reload(); assert.equal(button(""), undefined); assert.match($(".settings").textContent, /Recycle area.*Empty/);
  host.state.recycle.items = [item]; S.view = "task"; page.post(null); await reload();
});
test("the terminal of an earlier round says so, in the chat and over the terminal", async () => {
  const c = card("d1"), tags = () => all(".tag").map(n => n.textContent); assert.deepEqual(tags(), []);
  c.earlier = true; await reload(); assert.ok(tags().length && tags().every(w => w === "Earlier round"));
  S.mode = "terminal"; S.dispatch = "d1"; await reload();
  assert.equal($(".console-top").querySelector(".tag")?.textContent, "Earlier round");
  assert.match(all(".pick").find(n => n.dataset.key === "term-d1").textContent, /Earlier round$/); assert.doesNotMatch(all(".pick").find(n => n.dataset.key === "term-d2").textContent, /Earlier/);
  c.earlier = false; S.mode = "chat"; await reload();
});
test("in a narrow column the two menus and the words over the terminal are never cut", () => {
  const css = readFileSync(new URL("../web/style.css", import.meta.url), "utf8"), narrow = /@container talk \(max-width: 460px\) \{(.*)\}/.exec(css)[1];
  assert.match(narrow, /\.tools \{ flex-wrap: wrap/); assert.match(narrow, /\.tools \.select \{ flex: none/);
  assert.match(css, /\.stand-in \.event \.words \{ white-space: normal; overflow: visible/);
});
