// What the person ruled, as rows: the versions of the acceptance rule, and what was accepted or sent back.
// The ledger holds them; the file in the project's notes is a copy that people and agents can read.
import { closeSync, constants, fstatSync, openSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { counterLocation, localTime, taskLimits } from '../ui/surface.mjs'
import { redact } from '../ui/files.mjs'

export const FILE = 'murcott-rulings.md'
const HEAD = '| 時間 | 任務 | 候選 | 裁決 | 原話 | 取代 | 證據 |\n| --- | --- | --- | --- | --- | --- | --- |\n'
const WORDS = 500

/** Oldest first. `current`: this is what holds now. */
export function rulingsOf(ledger, records, only = null) {
  return ledger.tasks().filter(id => only === null || id === only).flatMap(task => {
    const view = ledger.view(task), live = new Set(view.lines.filter(l => !l.voided).map(l => l.job)), last = new Map()
    const candidates = new Map(), resolvedOn = new Map(), latestFlag = new Map(), versions = new Map()
    const limits = taskLimits(records, task)
    const counters = new Map(), byCandidate = new Map(), evidenceAt = new Map()
    const remember = (cand, location) => {
      if (!location) return
      if (!byCandidate.has(cand)) byCandidate.set(cand, new Map())
      byCandidate.get(cand).set(location.ref, location)
    }
    for (const { command: c } of view.history) {
      if (c.kind === 'counter') {
        const location = counterLocation(records, c)
        counters.set(c.id, location)
        remember(c.cand, location)
      }
      if (c.kind === 'flag' && c.status === 'done' && c.cand) {
        // A later dispatch may explicitly reuse this commit. Keep the original round.
        resolvedOn.set(c.id, candidates.get(c.cand))
        remember(c.cand, counters.get(c.ref))
      }
      if (c.kind === 'judge') {
        last.set(c.job, c.id)
        // A later objection must not change the evidence shown for an earlier decision.
        evidenceAt.set(c.id, [...(byCandidate.get(c.cand)?.values() ?? [])])
      }
      if (c.kind === 'candidate') candidates.set(c.cand, c)
      if (c.kind === 'flag') latestFlag.set(c.ref, c.id)
    }
    const rules = new Map(view.history.filter(e => e.command.kind === 'rule').map(e => [e.command.rev, e.command.id]))
    return view.history.filter(({command:c}) => ['rule', 'judge'].includes(c.kind) ||
      (c.kind === 'flag' && c.status === 'done' && c.text && c.cand)).map(({ seq, command: c, unsigned }) => {
      const rule = c.kind === 'rule'
      if (c.kind === 'flag') {
        const candidate = resolvedOn.get(c.id)
        return { id:c.id, seq, task, title:records.task(task)?.title ?? task, kind:'resolution',
          scope:'counter', limits, locations:[counters.get(c.ref)].filter(Boolean),
          at:localTime(records.time(c.id)), rev:candidate?.rev, round:candidate?.gen, cand:c.cand,
          counter:c.ref, text:c.text, verdict:null, replaces:null, check:null,
          current:live.has(candidate?.job) && latestFlag.get(c.ref) === c.id }
      }
      const version = rule ? c.rev : (versions.get(c.job) ?? 0) + 1
      if (!rule) versions.set(c.job, version)
      return { id: c.id, seq, task, title: records.task(task)?.title ?? task, kind: c.kind, at: localTime(records.time(c.id)),
        version, check:c.check ?? null,
        scope:rule ? 'task' : 'candidate', limits, locations:evidenceAt.get(c.id) ?? [],
        rev: c.rev, round: rule ? null : c.gen, cand: rule ? null : c.cand, verdict: rule ? null : c.verdict, text: c.text,
        // The one before that this one takes the place of.
        replaces: rule ? rules.get(c.prev) ?? null : view.history.some(e => e.command.id === c.ref && e.command.kind === 'judge') ? c.ref : null,
        current: rule ? c.rev === view.revision : live.has(c.job) && last.get(c.job) === c.id, unsigned: unsigned ?? null }
    })
  }).sort((a, b) => a.seq - b.seq).map(({ seq, ...row }) => row)
}

const cell = text => text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n+/g, '<br>')
const evidence = r => 'ruling:' + r.id
function line(r) {
  // The notes may be shared, so what looks like a key is masked. The ledger keeps the words as they are.
  const words = redact(r.text), said = words.length > WORDS ? words.slice(0, WORDS) + '…' : words
  return '| ' + [r.at ?? '', cell(redact(r.title)) + ' (' + r.task + ')', r.cand?.slice(0, 9) ?? '',
    r.kind === 'rule' ? '驗收規則 v' + r.rev : (r.kind === 'resolution' ? '解決反例' : r.verdict === 'PASS' ? '通過' : '退回') + '（第 ' + r.round + ' 輪）',
    cell(said), r.replaces ?? '', evidence(r) + (r.cand ? ' commit:' + r.cand : '') +
      (r.kind === 'judge' ? ' v' + r.version : '') + (r.counter ? ' counter:' + r.counter : '') +
      (r.check ? ' check:' + r.check : '') + ' scope:' + r.scope +
      (r.kind === 'rule' && r.limits ? ' limits:' + cell(redact(r.limits).slice(0, WORDS)) : '') +
      r.locations.map(loc => ' file:' + cell(redact(loc.path)) + (loc.line ? ':' + loc.line : '') +
        (loc.cand !== r.cand ? ' at:' + loc.cand : '')).join('')].join(' | ') + ' |\n'
}
// Adds rows at the end and changes nothing that is there. A link in the place of the file is not followed.
function add(file, rows) {
  const fd = openSync(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644)
  try {
    if (!fstatSync(fd).isFile()) throw Error('not a file')
    const old = readFileSync(fd, 'utf8')
    // Written before, by a run that ended before it could note that.
    const fresh = rows.filter(r => !old.includes(evidence(r) + ' '))
    if (fresh.length) writeSync(fd, (old ? old.endsWith('\n') ? '' : '\n' : HEAD) + fresh.map(line).join(''))
  } finally { closeSync(fd) }
}

/** write() never throws: a ruling holds whether or not the copy could be made. problem() then says why not. */
export function openRulings({ meta, ledger, records }) {
  const file = join(meta, FILE), noted = id => 'ruling-written:' + id
  let problem = null
  return {
    problem: () => problem,
    write() {
      const rows = rulingsOf(ledger, records).filter(r => !records.setting(noted(r.id)))
      if (!rows.length) { problem = null; return }
      try { add(file, rows); for (const r of rows) records.putSetting(noted(r.id), '1'); problem = null }
      catch (e) { problem = { code: 'rulings_unwritten', message: rows.length + ' ruling(s) could not be written to ' + file, path: file, n: rows.length, why: e.code ?? String(e.message) } }
    }
  }
}
