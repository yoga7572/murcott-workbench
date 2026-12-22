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
  if (url.startsWith("/ui/tasks/T1/activity")) return {...host.activity, dispatch: "d1", more: false};
  if (url.startsWith("/ui/tasks/T1/terminal")) return host.terminal;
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
  host.task.cards.push({...card("d1"), id: "d2", gen: 2, stage: "pending", actions: ["open", "send"]}); await reload(); assert.deepEqual(names(), ["Return"]);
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
