import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { init, append, show, project } from './ledger.mjs';

const cli = fileURLToPath(new URL('./ledger.mjs', import.meta.url));
const owner = 'owner', task = 'csv-mask';
const e = (id, kind, fields) => ({ id, kind, task, ...fields });
const say = e('q', 'say', { scope: 'main', text: 'CSV 导出要隐藏手机号。' });
const rule = e('v1', 'rule', { prev: 0, rev: 1, ref: 'q', text: '隐藏后四位' });
const a = { rev: 1, gen: 1, job: 'j1', seat: 'alpha' };
const b = { rev: 1, gen: 2, job: 'j2', seat: 'beta' };
const dispatch = x => e(x.job, 'dispatch', x);
const cand = (x, id) => e(id, 'candidate', { ...x, cand: id, ref: x.job, text: '合成候选 ' + id });
const receipt = (x, c) => e('done-' + c, 'receipt', { ...x, cand: c, work: 'DONE', text: '已完成实现' });
const judge = (x, c, id = 'decision', verdict = 'PASS', ref = 'done-' + c) =>
  e(id, 'judge', { ...x, cand: c, receipt: 'done-' + c, ref, verdict, text: '本人裁定' });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-ledger-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'private');
  init(dir, owner);
  const put = (c, who = owner) => append(dir, who, c);
  put(say); put(rule); put(dispatch(a));
  return { dir, put, state: () => show(dir, task) };
}
function child(dir, actor) {
  const p = spawn(process.execPath, [cli, 'append', dir, actor], { stdio: 'pipe' });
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
  put(e('ex', 'counter', { ...a, cand: 'c1', ref: 'decision', text: '短号码仍明文' }), 'beta');
  put(e('ask', 'ask', { ref: 'ex', text: '请本人决定是否改判' }), 'beta');
  assert.equal(state().verdict, 'PASS');
  put(judge(a, 'c1', 'reverse', 'FAIL', 'ask'));
  const s = state();
  assert.deepEqual([s.rule, s.verdict, s.work], ['v1', 'FAIL', 'DONE']);
  assert.equal(s.history[0].command.text, say.text);
  assert.ok(s.history.find(x => x.command.id === 'decision').obsolete);
  assert.deepEqual(project(owner, s.history, task), s);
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
  put(e('v2', 'rule', { prev: 1, rev: 2, ref: 'q', text: '改为隐藏所有手机号' }));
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