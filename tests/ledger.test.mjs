import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { init, append, show, project } from '../core/ledger.mjs';

const cli = fileURLToPath(new URL('../core/ledger.mjs', import.meta.url));
const owner = 'owner', task = 'csv-mask', P = 'rex2-test';
const e = (id, kind, fields) => ({ id, kind, task, ...fields });
const say = e('q', 'say', { scope: 'main', text: 'CSV 导出要隐藏手机号。' });
const rule = e('v1', 'rule', { prev: 0, rev: 1, void: [], ref: 'q', text: '隐藏后四位' });
const a = { rev: 1, gen: 1, job: 'j1', seat: 'alpha' };
const b = { rev: 1, gen: 2, job: 'j2', seat: 'beta' };
// Both dispatches sit on the same development line: b replaces a.
const dispatch = x => e('dispatch-' + x.job, 'dispatch', { ...x, line: 'dev', role: 'dev' });
const cand = (x, id) => e(id, 'candidate', { ...x, cand: id, ref: 'dispatch-' + x.job, text: '合成候选 ' + id });
const receipt = (x, c) => e('done-' + c, 'receipt', { ...x, cand: c, work: 'DONE', text: '已完成实现' });
const judge = (x, c, id = 'decision', verdict = 'PASS', ref = 'done-' + c) =>
  e(id, 'judge', { ...x, cand: c, receipt: 'done-' + c, ref, verdict, text: '本人裁定' });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-ledger-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'private');
  init(dir, P, owner);
  const put = (c, who = owner) => append(dir, P, who, c);
  put(say); put(rule); put(dispatch(a));
  return { dir, root, put, state: () => show(dir, P, task, owner) };
}
function child(dir, actor) {
  const p = spawn(process.execPath, [cli, 'append', dir, P, actor], { stdio: 'pipe' });
  let out = '', err = '';
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { err += d; });
  const done = new Promise((res, rej) => {
    p.once('error', rej);
    p.once('close', code => res({ code, out, err }));
  });
  return { send: body => p.stdin.end(body), done };
}

test('原话、旁问、派工、完成、反例、本人改判分离', t => {
  const { put, state } = fixture(t);
  put(e('aside', 'say', { scope: 'aside', text: '是不是也要隐藏邮箱？' }), 'beta');
  put(e('reply', 'reply', { ref: 'aside', text: '我觉得要' }), 'alpha');
  put(cand(a, 'c1'), 'alpha'); put(receipt(a, 'c1'), 'alpha');
  assert.equal(state().work, 'DONE'); assert.equal(state().verdict, 'UNDECIDED');
  put(judge(a, 'c1'));
  // beta holds no dispatch here: an unassigned counterexample names only the candidate.
  put(e('ex', 'counter', { cand: 'c1', ref: 'decision', text: '短号码仍明文' }), 'beta');
  put(e('ask', 'ask', { ref: 'ex', text: '请本人决定是否改判' }), 'beta');
  assert.equal(state().verdict, 'PASS');
  put(judge(a, 'c1', 'reverse', 'FAIL', 'ask'));
  const s = state();
  assert.deepEqual([s.rule, s.verdict, s.work], ['v1', 'FAIL', 'DONE']);
  assert.equal(s.history[0].command.text, say.text);
  assert.ok(s.history.find(x => x.command.id === 'decision').obsolete);
  assert.deepEqual(project(owner, s.history, task, owner), s);
});

test('重派迟报只能留在原派单', t => {
  const { put, state } = fixture(t);
  put(cand(a, 'c1'), 'alpha'); put(dispatch(b));
  put(cand(b, 'c2'), 'beta'); put(receipt(a, 'c1'), 'alpha');
  assert.deepEqual([state().assignment, state().work, state().verdict],
    ['j2', 'NO_RECEIPT', 'UNDECIDED']);
  assert.ok(state().history.at(-1).obsolete);
  assert.throws(() => put(judge(a, 'c1')), /stale/);
});

test('执行中改要求，原裁决版本不再有效', t => {
  const { put, state } = fixture(t);
  put(cand(a, 'c1'), 'alpha');
  put(e('v2', 'rule', { prev: 1, rev: 2, void: '*', ref: 'q', text: '改为隐藏所有手机号' }));
  put(receipt(a, 'c1'), 'alpha');
  assert.deepEqual([state().revision, state().assignment, state().receipt], [2, null, null]);
  assert.throws(() => put(dispatch(b)), /stale/);
});

test('重复、ID 冲突、伪造本人和错席位', t => {
  const { put, state } = fixture(t);
  assert.equal(put(say).inserted, false);
  assert.throws(() => put({ ...say, text: '不同原话' }), /conflict/);
  assert.throws(() => put(say, 'beta'), /conflict/);
  assert.throws(() => put({ ...cand(a, 'c1'), actor: owner }, 'beta'), /fields/);
  assert.throws(() => put(cand(a, 'c1'), 'beta'), /seat/);
  put(cand(a, 'c1'), 'alpha');
  assert.throws(() => put(receipt({ ...a, gen: 2 }, 'c1'), 'alpha'), /tuple/);
  put(receipt(a, 'c1'), 'alpha');
  assert.throws(() => put(judge(a, 'c1'), 'alpha'), /owner/);
  assert.equal(state().verdict, 'UNDECIDED');
});

test('半条 stdin、完整对象后残行、截断数据库均不报成功', async t => {
  const { dir, state } = fixture(t);
  for (const body of ['{"id":', JSON.stringify(say) + '\n{']) {
    const p = child(dir, owner); p.send(body);
    const r = await p.done;
    assert.notEqual(r.code, 0); assert.equal(r.out, '');
    assert.equal(state().history.length, 3);
  }
  const file = join(dir, 'ledger.sqlite');
  truncateSync(file, Math.floor(statSync(file).size / 2));
  assert.throws(state);
});

test('两个独立 CLI 进程同时追加：两条都保留', async t => {
  const { dir, state } = fixture(t);
  const p = child(dir, 'alpha'), q = child(dir, 'beta');
  p.send(JSON.stringify(e('left', 'reply', { ref: 'q', text: '甲的意见' })));
  q.send(JSON.stringify(e('right', 'reply', { ref: 'q', text: '乙的意见' })));
  const results = await Promise.all([p.done, q.done]);
  for (const r of results) {
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).inserted, true);
  }
  assert.deepEqual(state().history.slice(3).map(x => x.command.id).sort(), ['left', 'right']);
});
test('J 专案绑定：甲专案帐本以乙专案识别字读或写都被拒绝', t => {
  const { dir, state } = fixture(t);
  const before = state();
  assert.throws(() => show(dir, 'other-project', task, owner), /project mismatch.*rex2-test.*other-project/);
  assert.throws(() => append(dir, 'other-project', 'beta',
    e('x', 'say', { scope: 'aside', text: '串门' })), /project mismatch/);
  assert.throws(() => show(dir, '', task, owner), /project/);
  assert.deepEqual(state(), before);
  const r = spawnSync(process.execPath, [cli, 'show', dir, 'other-project', task, owner], { encoding: 'utf8' });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /project mismatch/); assert.equal(r.stdout, '');
});

test('K 存档建表样本产生的旧格式帐本与未知版本均被拒绝，错误说明格式版本', t => {
  const root = mkdtempSync(join(tmpdir(), 'wb-ledger-old-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const old = join(root, 'old');
  mkdirSync(old, {mode:0o700});
  const legacy = new DatabaseSync(join(old, 'ledger.sqlite'));
  try {
    legacy.exec('CREATE TABLE meta(owner TEXT NOT NULL); ' +
      'CREATE TABLE events(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, actor TEXT NOT NULL, body TEXT NOT NULL)');
    legacy.prepare('INSERT INTO meta VALUES (?)').run(owner);
    legacy.prepare('INSERT INTO events(id,actor,body) VALUES (?,?,?)').run(say.id,owner,JSON.stringify(say));
  } finally { legacy.close(); }
  assert.throws(() => show(old, P, task, owner), /format version 0/);
  assert.throws(() => append(old, P, owner, rule), /format version 0/);
  const future = join(root, 'future');
  init(future, P, owner);
  const db = new DatabaseSync(join(future, 'ledger.sqlite'));
  db.exec('PRAGMA user_version=7'); db.close();
  assert.throws(() => show(future, P, task, owner), /format version 7/);
});
