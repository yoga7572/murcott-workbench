import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { init, append, show, event } from '../core/ledger.mjs';
import { brief } from '../core/room.mjs';

// Parallel development and independent review on one task.
const P = 'rex2-lines', owner = 'owner', task = 'mask';
const e = (id, kind, fields) => ({ id, kind, task, ...fields });
const dev = (gen, seat, rev = 1) => ({ rev, gen, job: 'dev-' + gen, seat });
const rv = (line, gen, seat, rev = 1) => ({ rev, gen, job: `${line}-${gen}`, seat });
const devDispatch = (x, extra = {}) => e('dispatch-' + x.job, 'dispatch', { ...x, line: 'build', role: 'dev', ...extra });
const rvDispatch = (x, line, target) => e('dispatch-' + x.job, 'dispatch', { ...x, line, role: 'review', target });
const cand = (x, c) => e('cand-' + x.job, 'candidate', { ...x, cand: c, ref: 'dispatch-' + x.job, text: '候选 ' + c });
const receipt = (x, c, work = 'DONE') =>
  e('rcpt-' + x.job, 'receipt', { ...x, cand: c, work, text: x.seat + ' 回报 ' + work });
const counter = (x, c, id, ref) => e(id, 'counter', { ...x, cand: c, ref, text: x.seat + ' 的反例' });
const judge = (x, c, id, verdict, ref) =>
  e(id, 'judge', { ...x, cand: c, receipt: 'rcpt-' + x.job, ref, verdict, text: '本人验收 ' + verdict });
const rule = (id, rev, scope) => e(id, 'rule', { prev: rev - 1, rev, void: scope, ref: 'q', text: '裁决 ' + rev });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-lines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'ledger');
  init(dir, P, owner);
  const put = (c, who = owner) => append(dir, P, who, c);
  const state = (viewer = owner) => show(dir, P, task, viewer);
  const line = (s, name) => s.lines.find(l => l.line === name);
  const entry = (s, id) => s.history.find(h => h.command.id === id);
  put(e('q', 'say', { scope: 'main', text: '手机号脱敏导出' }));
  put(rule('v1', 1, []));
  // A development line with a delivered, completed candidate c1.
  const d1 = dev(1, 'alpha');
  put(devDispatch(d1)); put(cand(d1, 'c1'), 'alpha');
  return { dir, put, state, line, entry, d1 };
}
// Current state without the history, for "nothing changed" comparisons.
const facts = ({ history, ...rest }) => rest;

test('A 开发交件并回报完成后加派独审：开发完成状态与候选不变，独审线待回报', t => {
  const { put, state, line, entry, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  const before = state();
  const r1 = rv('check', 1, 'gamma');
  put(rvDispatch(r1, 'check', 'c1'));
  const s = state();
  assert.deepEqual([s.assignment, s.candidate, s.work, s.receipt], ['dev-1', 'c1', 'DONE', 'rcpt-dev-1']);
  assert.deepEqual(line(s, 'build'), line(before, 'build'));
  assert.deepEqual([line(s, 'check').role, line(s, 'check').candidate, line(s, 'check').work],
    ['review', 'c1', 'NO_RECEIPT']);
  for (const id of ['dispatch-dev-1', 'cand-dev-1', 'rcpt-dev-1']) assert.equal(entry(s, id).obsolete, false);
  assert.equal(brief(s, owner).proposal.id, 'cand-dev-1');
});

test('B 对已有否决结论的候选加派独审：否决仍是当前结论', t => {
  const { put, state, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  put(judge(d1, 'c1', 'no', 'FAIL', 'rcpt-dev-1'));
  put(rvDispatch(rv('check', 1, 'gamma'), 'check', 'c1'));
  const s = state();
  assert.deepEqual([s.verdict, s.decision, s.work], ['FAIL', 'no', 'DONE']);
  assert.equal(brief(s, owner).review.id, 'no');
  assert.equal(brief(s, owner).previousFailure, null);
});

test('C 连续更换两次独审席位后开发回执才到：回执有效，首位独审迟到的回执记为过期，反例仍留在候选名下', t => {
  const { put, state, line, entry, d1 } = fixture(t);
  const r1 = rv('check', 1, 'gamma'), r2 = rv('check', 2, 'delta'), r3 = rv('check', 3, 'eps');
  put(rvDispatch(r1, 'check', 'c1')); put(rvDispatch(r2, 'check', 'c1')); put(rvDispatch(r3, 'check', 'c1'));
  put(receipt(d1, 'c1'), 'alpha');
  const s = state();
  assert.deepEqual([s.work, s.receipt], ['DONE', 'rcpt-dev-1']);
  assert.equal(entry(s, 'rcpt-dev-1').obsolete, false);
  assert.deepEqual([line(s, 'check').job, line(s, 'check').seat, line(s, 'check').work],
    ['check-3', 'eps', 'NO_RECEIPT']);
  // gamma's work arrives late: its receipt is obsolete, its finding on c1 is not.
  assert.equal(put(counter(r1, 'c1', 'late-ex', 'rcpt-dev-1'), 'gamma').inserted, true);
  assert.equal(put(receipt(r1, 'c1'), 'gamma').inserted, true);
  const after = state();
  assert.deepEqual(facts(after), facts(s));
  assert.equal(entry(after, 'late-ex').obsolete, false);
  assert.equal(entry(after, 'rcpt-check-1').obsolete, true);
  assert.equal(entry(after, 'late-ex').actor, 'gamma');
  assert.deepEqual(brief(after, owner).reviewerCounterexamples.map(x => x.id), ['late-ex']);
  put(judge(d1, 'c1', 'ok', 'PASS', 'rcpt-dev-1'));
  assert.equal(state().verdict, 'PASS');
});

test('D 同一候选两位独审：一位重派，另一位的有效回执不受影响', t => {
  const { put, state, line, entry } = fixture(t);
  const g = rv('one', 1, 'gamma'), d = rv('two', 1, 'delta'), d2 = rv('two', 2, 'eps');
  put(rvDispatch(g, 'one', 'c1')); put(rvDispatch(d, 'two', 'c1'));
  put(receipt(g, 'c1'), 'gamma');
  put(rvDispatch(d2, 'two', 'c1'));
  const s = state();
  assert.deepEqual([line(s, 'one').work, line(s, 'one').receipt], ['DONE', 'rcpt-one-1']);
  assert.equal(entry(s, 'rcpt-one-1').obsolete, false);
  assert.deepEqual([line(s, 'two').seat, line(s, 'two').work], ['eps', 'NO_RECEIPT']);
  assert.equal(entry(s, 'dispatch-two-1').obsolete, true);
  // The replaced seat's late receipt cannot touch either line.
  put(receipt(d, 'c1'), 'delta');
  assert.deepEqual(facts(state()), facts(s));
});

test('E 独审互不可见：乙交卷前看不到甲的反例与回执，交卷后可见，本人始终可见', t => {
  const { dir, put, state, line } = fixture(t);
  const g = rv('one', 1, 'gamma'), d = rv('two', 1, 'delta');
  put(rvDispatch(g, 'one', 'c1')); put(rvDispatch(d, 'two', 'c1'));
  put(counter(g, 'c1', 'g-ex', 'cand-dev-1'), 'gamma');
  put(e('g-ask', 'ask', { ref: 'g-ex', text: '甲的反例要不要升级？' }), 'gamma');
  put(receipt(g, 'c1', 'BLOCKED'), 'gamma');
  const ids = s => s.history.map(h => h.command.id);
  const blind = state('delta');
  for (const id of ['g-ex', 'g-ask', 'rcpt-one-1']) assert.equal(ids(blind).includes(id), false, id);
  assert.deepEqual([line(blind, 'one').work, line(blind, 'one').receipt], ['HIDDEN', null]);
  const bb = brief(blind, 'delta');
  assert.deepEqual([bb.counterexamples, bb.questions], [[], []]);
  assert.throws(() => event(dir, P, task, 'g-ex', 'delta'), /not visible/);
  for (const v of [owner]) {
    const full = brief(state(v), v);
    assert.deepEqual(full.reviewerCounterexamples.map(x => x.id), ['g-ex']);
    assert.equal(line(full, 'one').work, 'BLOCKED');
  }
  put(receipt(d, 'c1'), 'delta');
  const open = state('delta');
  for (const id of ['g-ex', 'g-ask', 'rcpt-one-1']) assert.equal(ids(open).includes(id), true, id);
  assert.equal(line(open, 'one').work, 'BLOCKED');
  assert.equal(event(dir, P, task, 'g-ex', 'delta').actor, 'gamma');
});

test('F1 改判只点名作废开发线：独审线的回执与反例留在当前摘要', t => {
  const { put, state, line, entry, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  const g = rv('check', 1, 'gamma');
  put(rvDispatch(g, 'check', 'c1'));
  put(counter(g, 'c1', 'g-ex', 'rcpt-dev-1'), 'gamma');
  put(receipt(g, 'c1'), 'gamma');
  put(e('g-ask', 'ask', { ref: 'g-ex', text: '要不要改判？' }), 'gamma');
  put(rule('v2', 2, ['dev-1']));
  assert.equal(put(rule('v2', 2, ['dev-1'])).inserted, false); // idempotent retry
  assert.throws(() => put(rule('v2', 2, '*')), /conflict/);
  const s = state(), b = brief(s, owner);
  assert.deepEqual([s.revision, s.assignment, s.receipt, s.verdict], [2, null, null, 'UNDECIDED']);
  assert.equal(line(s, 'build').voided, true);
  assert.deepEqual([line(s, 'check').voided, line(s, 'check').work], [false, 'DONE']);
  assert.equal(entry(s, 'rcpt-dev-1').obsolete, true);
  assert.equal(entry(s, 'rcpt-check-1').obsolete, false);
  assert.deepEqual(b.reviewerCounterexamples, []);
  assert.deepEqual(b.byOtherCandidate[0].reviewerCounterexamples.map(x => x.id), ['g-ex']);
  assert.deepEqual(b.questions.map(x => x.id), ['g-ask']);
  assert.equal(b.currentRule.id, 'v2');
});

test('F2 改判不点名任何线：全部保留，既有结论标为早于现行裁决', t => {
  const { put, state, line, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  const g = rv('check', 1, 'gamma');
  put(rvDispatch(g, 'check', 'c1'));
  put(counter(g, 'c1', 'g-ex', 'rcpt-dev-1'), 'gamma');
  put(judge(d1, 'c1', 'no', 'FAIL', 'g-ex'));
  assert.equal(state().decisionPredatesRule, false);
  put(rule('v2', 2, []));
  const s = state(), b = brief(s, owner);
  assert.deepEqual([s.revision, s.assignment, s.verdict, s.decision], [2, 'dev-1', 'FAIL', 'no']);
  assert.equal(s.decisionPredatesRule, true);
  assert.equal(line(s, 'build').decisionPredatesRule, true);
  assert.equal(b.review.predatesRule, true);
  assert.deepEqual(b.counterexamples.map(x => x.id), ['g-ex']);
  assert.equal(s.history.filter(h => h.command.kind !== 'rule').some(h => h.obsolete), false);
  // Seats keep working under their own dispatch tuple after the rule.
  put(receipt(g, 'c1'), 'gamma');
  assert.equal(line(state(), 'check').work, 'DONE');
  // A later explicit correction is no longer flagged.
  put(judge(d1, 'c1', 'yes', 'PASS', 'no'));
  assert.equal(state().decisionPredatesRule, false);
});

test('F3 改判作废全部：等同原做法，当前派单、候选、结论全部清空且旧版派单被拒', t => {
  const { put, state, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  const g = rv('check', 1, 'gamma');
  put(rvDispatch(g, 'check', 'c1'));
  put(counter(g, 'c1', 'g-ex', 'rcpt-dev-1'), 'gamma');
  put(judge(d1, 'c1', 'no', 'FAIL', 'g-ex'));
  put(rule('v2', 2, '*'));
  const s = state(), b = brief(s, owner);
  assert.deepEqual([s.assignment, s.candidate, s.receipt, s.verdict, s.decision],
    [null, null, null, 'UNDECIDED', null]);
  assert.ok(s.lines.every(l => l.voided));
  assert.ok(s.history.filter(h => !['say', 'rule'].includes(h.command.kind)).every(h => h.obsolete));
  assert.deepEqual([b.counterexamples, b.proposal, b.previousFailure.id], [[], null, 'no']);
  assert.throws(() => put(devDispatch(dev(2, 'beta'))), /stale/);
  assert.throws(() => put(judge(d1, 'c1', 'late', 'PASS', 'no')), /stale/);
});

test('G 作废后重派并明确沿用原候选可交付并验收；未明确沿用仍拒绝', t => {
  const { put, state, entry, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  put(rule('v2', 2, ['dev-1']));
  const d2 = dev(2, 'beta', 2);
  put(devDispatch(d2));
  assert.throws(() => put(cand(d2, 'c1'), 'beta'), /reused candidate/);
  assert.throws(() => put(devDispatch(dev(3, 'beta', 2), { reuse: 'nope' })), /unknown reused/);
  const d3 = dev(3, 'beta', 2);
  put(devDispatch(d3, { reuse: 'c1' }));
  put(cand(d3, 'c1'), 'beta'); put(receipt(d3, 'c1'), 'beta');
  put(judge(d3, 'c1', 'ok', 'PASS', 'rcpt-dev-3'));
  const s = state();
  assert.deepEqual([s.assignment, s.candidate, s.work, s.verdict], ['dev-3', 'c1', 'DONE', 'PASS']);
  assert.equal(entry(s, 'rcpt-dev-1').obsolete, true);
  // Reuse is per dispatch: a different line still cannot pick up c1 silently.
  put(devDispatch({ rev: 2, gen: 1, job: 'side-1', seat: 'zeta' }, { line: 'side' }));
  assert.throws(() => put(cand({ rev: 2, gen: 1, job: 'side-1', seat: 'zeta' }, 'c1'), 'zeta'),
    /reused candidate/);
});

test('H 任意身分提反例：被接受、作者保留、验收结论不变、归入其他人提的', t => {
  const { put, state, entry, d1 } = fixture(t);
  put(receipt(d1, 'c1'), 'alpha');
  put(judge(d1, 'c1', 'ok', 'PASS', 'rcpt-dev-1'));
  const before = facts(state());
  assert.equal(put(e('drive-by', 'counter', { cand: 'c1', ref: 'ok', text: '空值会崩' }), 'stranger').inserted, true);
  // A dispatch tuple cannot be borrowed by someone who is not its seat.
  assert.throws(() => put(counter(d1, 'c1', 'fake', 'ok'), 'stranger'), /seat/);
  assert.throws(() => put(e('ghost', 'counter', { cand: 'c9', ref: 'ok', text: 'x' }), 'stranger'), /unknown candidate/);
  const s = state(), b = brief(s, owner);
  assert.deepEqual(facts(s), before);
  assert.equal(entry(s, 'drive-by').actor, 'stranger');
  assert.deepEqual(b.otherCounterexamples.map(x => [x.id, x.actor]), [['drive-by', 'stranger']]);
  assert.deepEqual(b.reviewerCounterexamples, []);
  assert.equal(b.verdict, 'PASS');
});

test('线的约束：独审须指向已有候选、线不改角色、独审席位不能交候选', t => {
  const { put } = fixture(t);
  assert.throws(() => put(rvDispatch(rv('check', 1, 'gamma'), 'check', 'c9')), /unknown review target/);
  assert.throws(() => put(e('bad', 'dispatch', { ...rv('check', 1, 'g'), line: 'check', role: 'review' })), /target/);
  const g = rv('check', 1, 'gamma');
  put(rvDispatch(g, 'check', 'c1'));
  assert.throws(() => put(devDispatch(rv('check', 2, 'x'), { line: 'check' })), /role/);
  assert.throws(() => put(cand(g, 'c2'), 'gamma'), /review seat/);
  assert.throws(() => put(judge(g, 'c1', 'j', 'PASS', 'q')), /candidate mismatch/);
  assert.throws(() => put(rule('v2', 2, ['zzz'])), /unknown dispatch/);
  assert.throws(() => put(rule('v2', 2, ['dev-1', 'check-1'])), /ascending/);
});
