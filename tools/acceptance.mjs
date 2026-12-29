// What holds on this code, for each acceptance item. Pages say what is wanted; evidence files say what was seen.
//
//   node tools/acceptance.mjs seed  <pages> <evidence>            take over what the hand-kept table says, once
//   node tools/acceptance.mjs test  <pages> <evidence> [AC-…]     run the tests the items name, write down what came out
//   node tools/acceptance.mjs take  <pages> <evidence> results.json   what a walk wrote down
//   node tools/acceptance.mjs ask   <pages> <evidence> AC-1.5.1   one item: its words, its rules, its latest evidence
//   node tools/acceptance.mjs table <pages> <evidence> [0.1]      every item, and what holds now
//
// Evidence is one JSON object a line: { ac, item, result, saw, commit, judge }. Walks and tests write the same.
import { execFileSync, spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { fingerprint, PARTS, validPrint, differences, samePrint } from './fingerprint.mjs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const repo = path.resolve(import.meta.dirname, '..')
process.on('uncaughtException', error => { console.error(error.message.split('\n')[0]); process.exitCode = 1 })
const [, , verb, pages, evidence, ...rest] = process.argv
let app = null
const atApp = rest.indexOf('--app')
if (atApp >= 0) {
  if (!['ask', 'table'].includes(verb) || !rest[atApp + 1]) throw Error('--app is only for ask and table and requires a path')
  app = rest.splice(atApp, 2)[1]
}
if (!['seed', 'test', 'take', 'ask', 'table'].includes(verb) || !evidence) { console.error('usage: acceptance.mjs seed|test|take|ask|table <pages> <evidence> [item or version]'); process.exit(64) }
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }).trim()
const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
const ID = /^\s*\|\s*(AC-\d+\.\d+(?:\.\d+)?)\s*\|/

const items = new Map()
for (const file of readdirSync(pages).filter(name => /^路.-.*\.md$/.test(name)).sort()) {
  const text = readFileSync(path.join(pages, file), 'utf8')
  const rules = Object.fromEntries([...text.matchAll(/^### (2\.\d+)\b[^]*?(?=^#{2,3} |(?![^]))/gm)].map(hit => [hit[1], hit[0].trim()]))
  text.split('\n').forEach((line, at) => {
    const id = line.match(ID)?.[1]
    if (!id) return
    const parts = cells(line)
    if (parts.length !== 5) return
    const [, version, needs, words, how] = parts
    items.set(id, { id, version, words, how, at: `${file}:${at + 1}`, rules: (needs.match(/2\.\d+/g) ?? []).map(key => rules[key]).filter(Boolean) })
  })
}
const table = new Map(readFileSync(path.join(pages, '規格表.md'), 'utf8').split('\n').filter(line => ID.test(line)).map(line => [line.match(ID)[1], cells(line)]))
const testsOf = id => [...new Set((table.get(id)?.[7] ?? '').split(/[、；;,]/)
  .map(name => name.trim().replace(/^`|`$/g, ''))
  .filter(name => /\.(?:spec|test)\.(?:tsx|ts|mjs)$/.test(name)).map(name => path.basename(name)))]

const current = () => fingerprint({ repo, app })
const rows = () => {
  let names
  try { names = readdirSync(evidence) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  // Each invocation publishes an immutable batch. A crash can leave an unpublished temporary file,
  // not half a visible batch. Legacy append-only logs may have an incomplete final line.
  return names.filter(name => name.endsWith('.jsonl')).flatMap(name => {
    const file = path.join(evidence, name)
    const lines = readFileSync(file, 'utf8').split('\n')
    return lines.flatMap((line, at) => {
      if (!line.trim()) return []
      let row
      try { row = JSON.parse(line) } catch (error) {
        if (at === lines.length - 1) { console.error('Ignoring incomplete final evidence line: ' + path.basename(file)); return [] }
        throw error
      }
      if (!Number.isSafeInteger(row?.sequence) || row.sequence < 0 ||
          !Number.isSafeInteger(row.ordinal) || row.ordinal < 0 || typeof row.run !== 'string')
        throw Error('Missing or invalid evidence order in ' + name + '; recreate evidence with this tool.')
      return [row]
    })
  }).sort((a, b) => a.sequence - b.sequence ||
    (a.run < b.run ? -1 : a.run > b.run ? 1 : 0) || a.ordinal - b.ordinal)
}
function write(name, list) {
  mkdirSync(evidence, { recursive: true })
  const target = path.join(evidence, name), temp = path.join(evidence, '.pending-' + randomUUID())
  try {
    const seed = name === '0-from-the-table.jsonl'
    const prior = seed ? [] : rows()
    const sequence = seed ? 0 : prior.reduce((max, row) => Math.max(max, row.sequence), 0) + 1
    // Sequence numbers are local to one folder. Record which failures a recheck could resolve.
    const lines = list.map((row, ordinal) => {
      const after = new Set(prior.filter(old => old.result === '不過' &&
        (old.judge === '測試') === (row.judge === '測試') && old.ac.some(id => row.ac.includes(id)) &&
        samePrint(old.print, row.print)).map(old => old.run))
      return JSON.stringify({ ...row, sequence, ordinal, after: [...after] }) + '\n'
    })
    writeFileSync(temp, lines.join(''), { flag: 'wx' })
    // Atomic, and never overwrites a published seed or a previously imported walk.
    linkSync(temp, target)
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  } finally { rmSync(temp, { force: true }) }
}
function select(list, print) {
  const current = list.filter(row => samePrint(row.print, print) && row.result !== '沒驗到')
  const resolved = new Set(current.filter(row => row.result === '過' && Array.isArray(row.after)).flatMap(row => row.after))
  const unresolved = current.findLast(row => row.result === '不過' && !resolved.has(row.run))
  if (unresolved) return unresolved
  for (const candidates of [
    current,
    list.filter(row => row.result !== '沒驗到'),
    list.filter(row => samePrint(row.print, print)), list
  ]) if (candidates.length) return candidates.at(-1)
}
function stateOf(id, all, print) {
  const mine = all.filter(row => row.ac.includes(id))
  const seen = select(mine.filter(row => row.judge !== '測試'), print)
  const test = select(mine.filter(row => row.judge === '測試'), print)
  const fresh = row => row && samePrint(row.print, print)
  // One walk may have several rows for an item: any that failed decides.
  const walk = seen && mine.filter(row => row.judge !== '測試' && row.run === seen.run &&
    (row.print === seen.print || samePrint(row.print, seen.print)))
  if (fresh(test) && test.result === '不過') return ['不過', test]
  if (walk?.some(row => row.result === '不過')) return [fresh(seen) ? '不過' : '不過（舊）', walk.find(row => row.result === '不過')]
  if (seen && seen.result !== '過') return [seen.result, seen]
  if (fresh(seen)) return ['過', seen]
  if (seen) return [fresh(test) && test.result === '過' ? '待重走，測試仍過' : '待重驗', seen]
  return fresh(test) && test.result === '過' ? ['待走查，測試過', test] : ['沒有證據', null]
}

if (verb === 'seed') {
  const order = git('rev-list', 'HEAD').split('\n')
  const wrote = write('0-from-the-table.jsonl', [...table].filter(([id]) => items.has(id)).map(([id, row]) => {
    const known = [...(row[6] + row[8]).matchAll(/(?<![0-9a-f])[0-9a-f]{9}(?![0-9a-f])/g)].map(hit => order.findIndex(full => full.startsWith(hit[0]))).filter(at => at >= 0)
    return { ac: [id], item: '原規格表', result: row[9], saw: row[8], commit: known.length ? order[Math.min(...known)] : '', judge: '走查', run: 'seed' }
  }))
  if (!wrote) throw Error('Evidence already has a seed file')
}

const unknown = saw => ({ result: '沒驗到', saw })
const firstLine = value => String(value ?? '').trim().split('\n').find(Boolean) || ''
const reason = proc => firstLine(proc.error?.message || proc.stderr || proc.stdout) || (proc.signal ? 'Process ended with ' + proc.signal : 'No complete test report')
const outcome = (passed, failed, skipped) => ({ result: failed.length ? '不過' : passed ? '過' : '沒驗到',
  saw: [...failed, skipped ? 'Skipped ' + skipped + ' tests' : '', !passed && !failed.length ? 'No test actually ran' : ''].filter(Boolean).join('; ') })
const decodeXML = value => value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|quot|apos|lt|gt));/gi, (_, dec, hex, name) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[name])
function hostTest(file, env) {
  const proc = spawnSync(process.execPath, ['--test', '--test-reporter=junit', file], { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 28 })
  const xml = proc.stdout ?? ''
  if (proc.error || proc.signal || !/<\/testsuites>\s*$/.test(xml)) return unknown(reason(proc))
  const cases = [...xml.matchAll(/<testcase\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/testcase>)/g)]
  let passed = 0, skipped = 0
  const failed = []
  for (const [, attrs, body = ''] of cases) {
    const fields = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(hit => [hit[1], decodeXML(hit[2])]))
    if (!fields.file) continue
    let actual
    try { actual = realpathSync(fields.file) } catch { continue }
    if (actual !== realpathSync(path.join(repo, file))) continue
    if (/<skipped\b/.test(body) || 'skipped' in fields || 'todo' in fields) skipped++
    else if (/<failure\b/.test(body) || 'failure' in fields) {
      // Node emits a synthetic file-level testcase when its child exits abnormally.
      if (((fields.name === path.basename(file) || fields.name === file || fields.name === actual) && /\b(?:exitCode|signal):/.test(body)) || /failureType:\s*['"](?:uncaughtException|unhandledRejection)['"]/.test(body))
        return unknown('Test process crashed: ' + (fields.failure || fields.name || reason(proc)))
      failed.push(fields.name || 'Test failed')
    } else if (fields.classname !== 'suite') passed++
  }
  if (proc.status !== 0 && !failed.length) return unknown(reason(proc))
  return outcome(passed, failed, skipped)
}
function builtPageMatches() {
  try {
    const marker = readFileSync(path.join(repo, 'desktop/out/window/built-from'), 'utf8').trim().match(/^([0-9a-f]{40}) clean$/)
    return !!marker && !git('diff', '--name-only', marker[1], '--', 'desktop/') &&
      !git('ls-files', '--others', '--exclude-standard', '--', 'desktop/')
  } catch { return false }
}
function deskTest(file, env, out) {
  if (!builtPageMatches()) return unknown('Rebuild the page before running desktop tests')
  const report = path.join(out, randomUUID() + '.json')
  const proc = spawnSync('node_modules/.bin/vitest', ['run', '--config', 'config/vitest.config.ts', '--maxWorkers=4', '--reporter=json', '--outputFile=' + report, file.slice(8)],
    { cwd: path.join(repo, 'desktop'), env, encoding: 'utf8', maxBuffer: 1 << 28 })
  if (proc.error || proc.signal) return unknown(reason(proc))
  try {
    const data = JSON.parse(readFileSync(report, 'utf8'))
    const matched = data.testResults.filter(one => realpathSync(one.name) === realpathSync(path.join(repo, file)))
    if (matched.length !== 1) return unknown(reason(proc))
    const one = matched[0], assertions = one.assertionResults
    const failed = assertions.filter(test => test.status === 'failed').map(test => test.title)
    const passed = assertions.filter(test => test.status === 'passed').length
    const skipped = assertions.length - passed - failed.length
    if (!failed.length && (proc.status !== 0 || one.status === 'failed' || data.success === false)) return unknown(firstLine(one.message) || reason(proc))
    return outcome(passed, failed, skipped)
  } catch { return unknown(reason(proc)) }
}

if (verb === 'test') {
  const print = current()
  const commit = git('rev-parse', 'HEAD'), run = randomUUID(), env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const want = rest.length ? rest : [...items.keys()].filter(id => items.get(id).version === '0.1')
  if (want.some(id => !items.has(id))) throw Error('Unknown acceptance item: ' + want.find(id => !items.has(id)))
  const files = git('ls-files', '-z').split('\0'), names = [...new Set(want.flatMap(testsOf))], did = new Map()
  const out = mkdtempSync(path.join(tmpdir(), 'acceptance-'))
  try {
    for (const name of names) {
      const found = files.filter(file => path.basename(file) === name)
      if (found.length !== 1) did.set(name, unknown(found.length ? 'Ambiguous file: ' + found.join(', ') : 'Test file not found'))
      else did.set(name, found[0].startsWith('desktop/') ? deskTest(found[0], env, out) : hostTest(found[0], env))
    }
    if (!samePrint(print, current())) throw Error('Product changed during testing; no evidence written')
    write('tests-' + run + '.jsonl', want.filter(id => testsOf(id).length).map(id => {
      const named = testsOf(id)
      return { ac: [id], item: named.join(', '), result: named.some(name => did.get(name).result === '不過') ? '不過' :
        named.some(name => did.get(name).result === '沒驗到') ? '沒驗到' : '過',
        saw: named.map(name => did.get(name).saw && name + ': ' + did.get(name).saw).filter(Boolean).join(' | '),
        commit, print, judge: '測試', run }
    }))
    console.log(names.length + ' test files, ' + [...did.values()].filter(one => one.result === '不過').length + ' failed, ' +
      [...did.values()].filter(one => one.result === '沒驗到').length + ' did not run')
  } finally { rmSync(out, { recursive: true, force: true }) }
}

if (verb === 'take') {
  if (!rest.length) throw Error('Give at least one results.json file')
  const batches = rest.map(file => {
    const bytes = readFileSync(file), run = createHash('sha256').update(bytes).digest('hex'), list = JSON.parse(bytes)
    if (!Array.isArray(list)) throw Error('Walk result must be an array')
    const checked = []
    for (const [at, row] of list.entries()) {
      const invalid = why => { throw Error('Walk row ' + (at + 1) + ': ' + why) }
      if (!row || !Array.isArray(row.ac)) invalid('ac must be an array')
      if (!row.ac.length) continue
      if (row.ac.some(id => typeof id !== 'string' || !items.has(id))) invalid('unknown acceptance item')
      if (!['程式', '模型', '本人'].includes(row.judge)) invalid('invalid judge')
      if (!['過', '不過', '沒驗到', '等本人'].includes(row.result)) invalid('invalid result')
      if (!('print' in row) || row.print !== null && !validPrint(row.print)) invalid('invalid print')
      if (['item', 'saw', 'commit'].some(key => typeof row[key] !== 'string')) invalid('missing text field')
      checked.push({ ac: row.ac, item: row.item, result: row.result, saw: row.saw, commit: row.commit, print: row.print, judge: row.judge, run })
    }
    return { run, checked }
  })
  for (const { run, checked } of batches) write('walk-' + run + '.jsonl', checked)
}
const all = rows()
const print = ['ask', 'table'].includes(verb) ? current() : null
if (verb === 'ask') for (const id of rest) {
  const it = items.get(id)
  if (!it) { console.log(`${id}: no page has it`); process.exitCode = 1; continue }
  const [state, row] = stateOf(id, all, print)
  console.log(`${id}  ${state}\n要的：${it.words}\n怎麼驗：${it.how}\n在：${it.at}\n規則：\n${it.rules.join('\n')}`)
  if (row) console.log(`最近一次：${row.result}，${row.judge}，${row.commit.slice(0, 9) || '沒有提交'}，和現在這份產物差在：${row.print ? differences(row.print, print).join('、') || '—' : '未知'}\n看到：${row.saw.slice(0, 160)}`)
  console.log(`PR：${table.get(id)?.[5] ?? '—'}　測試：${testsOf(id).join('、') || '—'}`)
}
if (verb === 'table') {
  const count = {}, version = rest[0] ?? '0.1'
  for (const it of items.values()) if (it.version === version) {
    const [state, row] = stateOf(it.id, all, print)
    count[state] = (count[state] ?? 0) + 1
    console.log(`| ${it.id} | ${it.words.slice(0, 40)} | ${state} | ${row?.commit.slice(0, 9) ?? '—'} | ${row?.judge ?? '—'} |`)
  }
  console.log(`${version} 共 ${Object.values(count).reduce((a, b) => a + b, 0)} 條：` + Object.entries(count).sort((a, b) => b[1] - a[1]).map(([state, n]) => `${state} ${n}`).join('、'))
  const commit = app ? JSON.parse(readFileSync(path.resolve(app, 'Contents/Resources/app/package.json'), 'utf8')).commit : git('rev-parse', 'HEAD')
  console.log(PARTS.map(key => key + ' ' + print[key].slice(0, 9)).join('、') + '、electronVersion ' + print.electronVersion + '、commit ' + commit)
}
