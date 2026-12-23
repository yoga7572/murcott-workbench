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
// Three more places, two of them in a second file.
const more = (from, path) => ({header: `@@ -${from} +${from} @@ ${path}`, lines: [{k: " ", o: from, n: from, t: "a"}, {k: "-", o: from + 1, n: null, t: "b"}, {k: "+", o: null, n: from + 1, t: "c"}]});
host.diff.files[0].hunks.push(more(900, "x")); host.diff.files.splice(1, 0, {path: "web/two.mjs", status: "M", adds: 2, dels: 2, binary: false, hunks: [more(5, "y"), more(40, "y")]});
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
const tab = async v => { S.side = v; S.sideOpen = true; await reload(); };
const proof = () => all(".proof li").map(n => n.textContent);
const type = (text, caret = text.length) => { const f = $("#chatText"); f.value = text; f.selectionStart = caret; for (const g of f.listeners.input) g(); };
const press = (k, more = {}) => { const e = {key: k, preventDefault() { e.stopped = true; }, stopPropagation() {}, ...more}; for (const g of $("#chatText").listeners.keydown) g(e); return !!e.stopped; };

test("the host's result and the agent's report stand side by side under their own names", async () => {
  assert.match(proof()[0], /^Host checks: 1 of 1 failed1 command, /); assert.equal(proof()[3], "It says itself: tests 84 pass 83 fail 1");
  const row = $(".checked"); assert.match(row.textContent, /The host ran the checks on 6be4131: failed/);
  assert.match(row.textContent, /node --test/); assert.match(row.textContent, /exit 1/);
  await tab("review");
  const parts = Object.fromEntries(all("#sideBody .part").map(n => [n.querySelector("h2").textContent, n.textContent]));
  assert.match(parts["Host checks"], /1 of 1 failed.*6be4131.*run by the host.*node --test.*exit 1/s);
  assert.match(parts["Agent’s own report"], /tests 84 pass 83 fail 1/); assert.doesNotMatch(parts["Agent’s own report"], /run by the host/);
});
test("without a run of the host's nothing says passed, whatever the agent reports", async () => {
  const c = card("cand1"), was = c.checks, at = host.task.cards.findIndex(x => x.id === "check1"), [check] = host.task.cards.splice(at, 1);
  c.receipt.text = "all checks passed";
  for (const [state, word] of [["none", "Not run yet"], ["queued", "Waiting to run"], ["running", "Running 1 of 1"], ["undeclared", "This work was handed over without commands to check"], ["skipped", "Not run"], ["something new", "Unknown"]]) {
    c.checks = {state, done: 0, ref: null, commands: ["node --test"]}; await reload();
    assert.equal(proof()[0], "Host checks: " + word); assert.equal(all(".proof li")[0].classList.contains("good"), false, state); assert.equal(all("#sideBody .checks .good").length, 0, state);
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
  for (const v of ["changes", "review", "task", "terminal", "record"]) { await tab(v); assert.deepEqual(names(), ["Return"], v); }
  await page.click($('[data-key="side-close"]')); assert.deepEqual(names(), ["Return"]); assert.ok($(".ask-card").querySelector(".go"), "alone, the card has it");
  $("#chatText").value = "words"; for (const f of $("#chatText").listeners.input) f(); assert.deepEqual(names(), ["Return"], "also while writing");
  // Work that waits to be opened, below a candidate that waits.
  host.task.cards.push({...card("d1"), id: "d9", gen: 3, stage: "pending", actions: ["open", "send"]}); await reload(); assert.deepEqual(names(), ["Return"]);
  const c = card("cand1"), actions = c.actions; c.actions = []; await reload(); assert.equal(names().length, 1); assert.ok($(".after").querySelector(".go"));
  host.task.cards.pop(); await reload(); assert.deepEqual(page.mains().map(n => n.id), ["chatSend"], "else the composer");
  $("#chatText").value = ""; for (const f of $("#chatText").listeners.input) f();
  c.actions = actions; S.sideOpen = true; S.side = "review"; await reload();
  for (const v of ["new", "tasks", "search", "settings", "docs"]) { S.view = v; await reload(); assert.ok(names().length <= 1, v); }
  S.view = "task"; await reload();
});
test("an unknown state of a counterexample counts as unresolved, in the panel and in the code", async () => {
  const x = card("x1"), note = () => $('[data-note="x1"]');
  for (const open of [undefined, null, "later"]) {
    x.open = open; await tab("review"); await page.settle(() => $('[data-key="x1"]'));
    const row = all("#sideBody .counter").find(n => n.dataset.key === "x1");
    assert.equal(row.querySelector(".small").firstChild.textContent, en.unresolved); assert.equal(row.classList.contains("closed"), false);
    await page.click($('[data-key="at-x1"]')); await page.settle(note); assert.equal(S.side, "changes"); assert.equal(note().querySelector("strong").textContent, en.unresolved); assert.equal(note().classList.contains("closed"), false);
  }
  x.open = false; await reload(); assert.equal(note().querySelector("strong").textContent, en.resolved); await tab("review"); assert.equal(all("#sideBody .counter")[0].classList.contains("closed"), true); assert.deepEqual(counterReview(host.task.cards, card("cand1")).seen, []);
  x.open = true; await reload();
});
test("the changes are seen place by place; seen folds one away, goes on, and is kept for this commit only", async () => {
  await tab("changes"); const at = i => page.find("spot" + i)[0], open = i => page.find("spot-top" + i)[0]?.getAttribute("aria-expanded"), word = () => $(".dx-count").textContent, total = S.diff.spots.length;
  assert.ok(total > 1); assert.equal(all(".seg").length, total); assert.equal(all(".seg").filter(n => n.classList.contains("has")).length, 1, "the place with an open counterexample is marked");
  await page.click(page.find("seg0")[0]); await page.settle(() => at(0) && S.spot === 0); assert.equal(word(), `1 / ${total} places, 0 seen`); assert.equal(open(0), "true"); assert.equal(page.find("spot-prev")[0].disabled, true);
  await page.click(page.find("see0")[0]); await page.settle(() => S.spot === 1 && at(1) && !S.jump); assert.equal(word(), `2 / ${total} places, 1 seen`); assert.equal(open(1), "true"); assert.equal(at(1).scrolled, 1);
  paint(); assert.equal(at(1).scrolled, 1, "a repaint does not pull the reader back");
  if (at(0)) assert.equal(open(0), "false"); assert.ok(page.find("seg0")[0].classList.contains("seen"));
  await page.click(page.find("spot-prev")[0]); await page.settle(() => S.spot === 0 && at(0)); assert.equal(open(0), "true", "stepping back opens it again"); assert.equal(word(), `1 / ${total} places, 1 seen`);
  for (let i = 1; i < total; i++) { await page.click(page.find("spot-next")[0]); await page.settle(() => S.spot === i && at(i)); }
  assert.equal(page.find("spot-next")[0].disabled, true);
  // The host was told nothing, and another commit starts from none.
  const {looked} = await import("../web/state.mjs"); assert.deepEqual([looked(S.cand), looked("another")], [[0], []]);
  assert.equal(JSON.stringify(JSON.parse(localStorage.getItem("murcott.looked"))), JSON.stringify({[S.cand]: [0]}));
  for (const [v, mode] of [["before", "before"], ["after", "after"], ["both", "both"]]) { await page.click(page.find("look-" + v)[0]); assert.equal($(".dx-file").dataset.mode, mode); }
  await page.click(page.find("file0")[0]); await page.settle(() => S.diff.index === 0);
});
test("the words about where a side question goes are never cut; a phone's switch is 44px", async () => {
  await page.click(page.find("mode-aside")[0]); assert.match($("#chatWill").textContent, /^Recorded in this task, not sent to a terminal/); await page.click(page.find("mode-main")[0]);
  const css = readFileSync(new URL("../web/style.css", import.meta.url), "utf8"), rule = s => [...css.matchAll(new RegExp("(?:^|[}\\s])" + s.replace(/[.#]/g, "\\$&") + " \\{([^}]*)\\}", "g"))].map(m => m[1]);
  for (const r of rule(".will")) assert.doesNotMatch(r, /nowrap|ellipsis|overflow: hidden/);
  assert.match(rule(".meta")[0], /flex-wrap: wrap/); 
  const phone = css.slice(css.indexOf("@media (max-width: 760px)")); assert.match(phone, /\.segment \.btn \{ min-height: 44px/); assert.match(phone, /\.tools \.segment \.btn \{ min-height: 44px/);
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

test("needs you: a task is one row with its next step, and every seat that waits has a card in it", async () => {
  host.state.locale = "en"; await reload();
  const line = () => $("#taskTop .wait-line").textContent;
  assert.match($("#rail .wait").textContent, /Waits for you to accept or return it/); assert.equal(line(), "Waiting for you: accept or return round 1 (1 more)");
  card("d1").waiting = "answer"; host.state.queues.decide.push({task: "T1", ref: "d1", text: null, kind: "answer"}); await reload();
  assert.equal(line(), "Waiting for you: accept or return round 1 (2 more)");
  const asks = all(".ask"); assert.deepEqual(asks.map(n => n.dataset.key), ["ask-d1", "ask-d2"]);
  // Only the terminal that was read is quoted, never one seat's screen under another's name.
  assert.deepEqual(asks.map(n => !!n.querySelector(".screen")), [false, true]);
  await page.click(page.find("to-terminal-d1")[0]); await page.settle(() => S.dispatch === "d1" && !S.loading); assert.equal(S.side, "terminal"); assert.match($("#sideBody .place").textContent, /^Read only/);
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
  c.stage = "received"; S.view = "new"; await reload(); assert.match($("#chatWill").textContent, /creates the task and starts nothing/); assert.equal(all(".hero .avatar").length, 0);
  type("build it @cod"); press("Enter"); assert.equal($("#chatText").value, "build it "); assert.match($("#chatWill").textContent, /Codex gets it.*the host runs: node --test/);
  await page.click(page.find("chip-x")[0]); type(""); S.view = "task"; await reload();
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
test("legacy-only recycle entries name their source and offer no empty action", async () => {
  const before = host.state.recycle, view = S.view;
  try {
    host.state.recycle = {days: 7, items: [], legacy: [{role: "dev", path: "/box/saved", from: "/trees/source", task: "T1"}]};
    S.view = "settings"; await reload();
    const section = all(".sheet").find(n => n.textContent.includes("/box/saved")); assert.ok(section);
    assert.ok(section.textContent.includes("/trees/source")); assert.ok(section.textContent.includes(host.state.tasks[0].title));
    assert.ok(section.textContent.includes("Left by an older version; not deleted automatically"));
    assert.doesNotMatch(section.textContent, /Empty/); assert.equal(section.querySelector("button"), null);
  } finally { host.state.recycle = before; S.view = view; await reload(); }
});
test("the terminal of an earlier round says so, in the chat and over the terminal", async () => {
  const c = card("d1"), tags = () => all(".tag").map(n => n.textContent); assert.deepEqual(tags(), []);
  c.earlier = true; await reload(); assert.ok(tags().length && tags().every(w => w === "Earlier round"));
  S.dispatch = "d1"; await tab("terminal");
  assert.equal($(".console-top").querySelector(".tag")?.textContent, "Earlier round");
  assert.match(all(".pick").find(n => n.dataset.key === "term-d1").textContent, /Earlier round$/); assert.doesNotMatch(all(".pick").find(n => n.dataset.key === "term-d2").textContent, /Earlier/);
  c.earlier = false; await tab("review");
});
test("in a narrow column the tools and the words over the terminal are never cut", () => {
  const css = readFileSync(new URL("../web/style.css", import.meta.url), "utf8"), narrow = /@container talk \(max-width: 460px\) \{(.*)\}/.exec(css)[1];
  assert.match(narrow, /\.tools \{ flex-wrap: wrap/);
  assert.match(css, /\.stand-in \.event \.words \{ white-space: normal; overflow: visible/);
});

test("each task is in one group, once; accepted ones are one line", async () => {
  const {groups} = await import("../web/rail.mjs"), was = [host.state.tasks, host.state.queues], T = (id, stage, needsMe = false) => ({id, title: "task " + id, stage, needsMe});
  host.state.tasks = [was[0][0], T("T2", "working"), T("T3", "todo"), T("T4", "accepted"), T("T5", "accepted"), T("T6", "returned", true), T("T7", "working", true)];
  host.state.queues = {...was[1], decide: [...was[1].decide.filter(x => x.task === "T1"), {task: "T7", ref: "d3", text: null, kind: "answer"}, {task: "T7", ref: "d4", text: null, kind: "answer"}]}; await reload();
  const ids = () => all("#rail .task").map(n => n.dataset.key).filter(k => k.startsWith("task-")).sort();
  assert.deepEqual(ids(), ["task-T1", "task-T2", "task-T3", "task-T6", "task-T7"], "a task with several seats that wait is still one row"); assert.equal(page.find("accepted")[0].textContent, "2 accepted");
  await page.click(page.find("accepted")[0]); assert.deepEqual(ids(), host.state.tasks.map(t => "task-" + t.id)); await page.click(page.find("accepted")[0]);
  const g = groups(); assert.deepEqual([g.needs, g.doing, g.resting, g.accepted].map(x => x.map(t => t.id).sort()), [["T1", "T6", "T7"], ["T2"], ["T3"], ["T4", "T5"]]);
  assert.match(page.find("task-T6")[0].textContent, /Returned\. Choose who continues/);
  // The bell counts tasks and shows only those.
  const bell = page.find("strip-needs")[0]; assert.equal(bell.textContent, "3"); await page.click(bell); assert.deepEqual(ids(), ["task-T1", "task-T6", "task-T7"]); await page.click(page.find("strip-work")[0]);
  await page.click(page.find("project")[0]); assert.deepEqual(ids(), []); await page.click(page.find("project")[0]);
  [host.state.tasks, host.state.queues] = was; await reload();
});
test("the checklist is what the host found missing, and can be hidden only once nothing is", async () => {
  const was = host.state.setup; assert.equal(page.find("setup-hide").length, 0); host.state.setup = []; await reload();
  await page.click(page.find("setup-hide")[0]); assert.equal($(".checklist"), null); host.state.setup = was; await reload(); assert.ok($(".checklist"));
});
test("only a seat chosen from the menu starts work; its name typed by hand, or a side question, does not", async () => {
  const sent = [], menu = () => $("#atMenu"), at = host.task.composer.at, send = async () => { const n = sent.length; press("Enter", {metaKey: true}); await page.settle(() => sent.length > n && !S.loading && !S.inline.size); return sent.at(-1); };
  page.post(async (url, {id, ...body}) => { sent.push([url, body]); return {status: 200, body: {}}; });
  const target = card("cand1").cand; host.task.composer.at = [{seat: "claude", does: null, gen: 1, target: null, by: "claude", why: "gone"}, {seat: "codex", does: "review", gen: 1, target, by: "claude", why: null}]; await reload();
  type("@Codex please look"); assert.equal(menu().hidden, true); assert.match($("#chatWill").textContent, /No @agent chosen: kept in this task only/);
  assert.deepEqual(await send(), ["/ui/tasks/T1/say", {text: "@Codex please look", to: null, mode: "main"}]);
  type("mail a@b"); assert.equal(menu().hidden, true, "an address is not a mention");
  // By keyboard: the seat that cannot be chosen says why and is passed over.
  type("look here @"); assert.equal(menu().hidden, false); assert.equal($("#chatText").getAttribute("aria-expanded"), "true");
  assert.match(page.find("at-claude")[0].textContent, /Its terminal is closed/); assert.equal(page.find("at-claude")[0].getAttribute("aria-disabled"), "true"); assert.match(page.find("at-codex")[0].textContent, /Independent review of round 1/);
  press("ArrowDown"); assert.equal($("#chatText").getAttribute("aria-activedescendant"), "at-1"); await page.click(page.find("at-claude")[0]); assert.equal($("#chips").hidden, true);
  press("Escape"); assert.equal(menu().hidden, true); type("look here @c"); assert.equal(menu().hidden, true, "closed stays closed for this one"); type("look here"); type("look here @c"); assert.equal(menu().hidden, false);
  assert.equal(press("Enter"), true); assert.equal($("#chatText").value, "look here "); assert.match($("#chips").textContent, /@Codex/); assert.match($("#chatWill").textContent, /Codex reviews round 1 independently/);
  assert.deepEqual(await send(), ["/ui/tasks/T1/dispatch", {seat: "codex", role: "review", target, start: true, text: "look here "}]);
  assert.equal($("#chips").hidden, true, "the next words start nothing by themselves"); type("and this"); assert.equal((await send())[0], "/ui/tasks/T1/say");
  // The kind of work is what the host offers at that moment.
  host.task.composer.at[1] = {seat: "codex", does: "dev", gen: 2, target: null, by: null, why: null}; await reload(); type("@"); press("Enter"); type("again");
  assert.deepEqual(await send(), ["/ui/tasks/T1/dispatch", {seat: "codex", role: "dev", start: true, text: "again"}]);
  host.task.composer.at[1] = {seat: "codex", does: "say", gen: 2, target: null, by: "codex", why: null}; await reload(); type("@"); press("Tab"); type("hi");
  assert.deepEqual(await send(), ["/ui/tasks/T1/say", {text: "hi", to: "codex", mode: "main"}]);
  // A side question lets the seat go, and there is no way to choose one.
  type("@"); press("Enter"); await page.click(page.find("mode-aside")[0]); assert.equal($("#chips").hidden, true); assert.equal($("#atButton").disabled, true); type("why? @"); assert.equal(menu().hidden, true);
  assert.deepEqual(await send(), ["/ui/tasks/T1/say", {text: "why? @", to: null, mode: "aside"}]); await page.click(page.find("mode-main")[0]);
  // Chosen, and then the host no longer allows it: nothing is sent.
  type("@"); press("Enter"); type("late"); host.task.composer.at[1] = {seat: "codex", does: null, gen: 2, target: null, by: "claude", why: "in_progress"}; await reload();
  assert.equal($("#chatSend").disabled, true); assert.match($("#chatWill").textContent, /Codex: Claude Code is still working on round 2/); await page.click(page.find("chip-x")[0]); type("");
  // A new task without a seat is only created.
  S.view = "new"; await reload(); type("write it down"); const n = sent.length; press("Enter", {metaKey: true}); await page.settle(() => sent.length > n); assert.deepEqual(sent.at(-1), ["/ui/tasks", {text: "write it down"}]);
  host.task.composer.at = at; page.post(null); S.view = "task"; S.task = "T1"; await reload();
});
test("the record says what counts, who decided, and whether a device signed it", async () => {
  await page.click(page.find("strip-work")[0]); if (!$("#rail .task")) await page.click(page.find("strip-work")[0]);
  S.flags = []; S.sideOpen = false; await reload(); assert.ok(page.find("side-record")[0].querySelector(".dot"), "a note nobody read has a dot"); await page.click(page.find("side-record")[0]); await page.settle(() => !S.loading);
  const text = () => $("#sideBody").textContent, rows = () => all(".log-row").map(n => n.dataset.key);
  assert.match(text(), /No decision here is signed by a device/); assert.match(text(), /Acceptance criteriav1: /); assert.match(text(), /Round 1Waiting for you/); assert.match(text(), /For debrief1.*回報成功不等於做了事/);
  assert.equal(page.find("side-record")[0].querySelector(".dot"), null); assert.ok(!rows().includes("log-d1")); const few = rows().length;
  await page.click(page.find("rec-all")[0]); assert.ok(rows().includes("log-d1") && rows().length > few); await page.click(page.find("rec-mine")[0]);
  const rule = host.task.cards.find(c => c.type === "rule"); Object.assign(rule, {unsigned: false, device: "laptop"}); await reload();
  assert.doesNotMatch(text(), /No decision here is signed/); assert.match(text(), /Signed by laptop/); Object.assign(rule, {unsigned: true, device: null}); await reload();
});
test("words that went out with a dispatch say how far they got", async () => {
  const m = {...host.task.cards[0], id: "d1.say", text: "start here", to: "claude", mode: "main", delivery: "sent", dispatch: "d1"}; host.task.cards.splice(1, 0, m); await reload();
  const n = all(".mine").find(x => x.dataset.ref === "d1.say"); assert.match(n.textContent, /@Claude Codestart here/); assert.match(n.textContent, /delivered$/); host.task.cards.splice(1, 1); await reload();
});
test("a phone has three places, and the task says there what it waits for", async () => {
  page.resize(390); S.sideOpen = false; S.view = "tasks"; await reload();
  assert.deepEqual(all("#mobile button").map(n => n.dataset.key), ["go-tasks", "go-search", "go-settings"]); assert.ok($(".list-page").querySelector(".wait"));
  S.view = "task"; await reload(); assert.match($("#bar .wait-line").textContent, /accept or return round 1/); assert.equal($("#taskTop").hidden, true);
  page.resize(1440); await reload();
});
