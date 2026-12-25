// What is known early is shown early: the first names before a large folder is listed, the first
// matching lines before all of it is searched. And a search nobody waits for any more is ended.
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createCrawler, findSearchTool } from '../core/repo/crawl.mjs'
import { searchText } from '../core/repo/search.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

const missing = findSearchTool() ? false : 'the search tool is not installed here'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(what, tries = 200) {
  for (; tries > 0; tries--) { const got = what(); if (got) return got; await pause(50) }
  assert.fail('waited too long')
}

/** A folder project whose search tool is a shell script; without one it is the real tool. */
async function opened(t, script, times, limits) {
  const place = scratch(t), root = path.join(place.dir, 'work'), file = name => path.join(place.dir, name)
  place.write(path.join(root, 'top.md'), 'x\n')
  let crawler
  if (script) {
    writeFileSync(file('tool'), '#!/bin/sh\n' + script(place.dir))
    chmodSync(file('tool'), 0o755)
    crawler = createCrawler({ tool: file('tool'), times })
  }
  const page = projects(t, place, { ...(crawler ? { crawler } : {}), ...(limits ? { limits } : {}) })
  const { repo } = await page.ask('repo.add', { path: root, kind: 'folder' })
  const params = more => ({ worktree: `id:${repo.id}::${root}`, ...more })
  let count = 0
  /** Asks as the page does, on a connection of its own that can be closed. */
  const subscribe = (method, more) => {
    const answers = [], connection = page.host.connection({ sendText: text => answers.push(JSON.parse(text)), sendBinary() {}, close() {} })
    void connection.onText(JSON.stringify({ id: 's' + ++count, method, params: params(more), stream: true }))
    return { answers, close: () => connection.onClose() }
  }
  return { place, root, page, subscribe, put: (name, text) => place.write(path.join(root, name), text),
    go: () => writeFileSync(file('go'), ''), ask: (method, more) => page.ask(method, params(more)),
    pids: () => { try { return readFileSync(file('pids'), 'utf8').trim().split('\n').map(Number) } catch { return [] } } }
}
const names = result => result.files.map(file => file.relativePath)
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

test('AC-2.2.3 names found so far are shown long before the folder is listed', async t => {
  const { ask, go } = await opened(t, dir => `case "$*" in *--max-depth*) printf 'README.md\\0'; exit 0;; esac
while [ ! -e "${dir}/go" ]; do sleep 0.05; done
printf 'README.md\\0far/README.md\\0'
`, { soon: 100, wait: 20_000 })
  const began = performance.now(), first = await ask('files.searchPaths', { query: 'README' }), took = performance.now() - began
  assert.deepEqual([names(first), first.incomplete, first.truncated], [['README.md'], true, true])
  assert.ok(took < 10_000, `took ${Math.round(took)} ms`)
  go()
  let found = first
  for (let tries = 0; tries < 100 && found.incomplete; tries++) { await pause(20); found = await ask('files.searchPaths', { query: 'README' }) }
  assert.deepEqual([names(found), found.totalCount, found.incomplete], [['README.md', 'far/README.md'], 2, undefined])
})

test('AC-2.2.3 a name nothing listed so far fits is waited for', async t => {
  const { ask, go } = await opened(t, dir => `case "$*" in *--max-depth*) printf 'README.md\\0'; exit 0;; esac
while [ ! -e "${dir}/go" ]; do sleep 0.05; done
printf 'README.md\\0far/needle.md\\0'
`, { soon: 50, wait: 20_000 })
  const asked = ask('files.searchPaths', { query: 'needle' })
  assert.equal(await Promise.race([asked, pause(600).then(() => 'waiting')]), 'waiting')
  go()
  assert.deepEqual(names(await asked), ['far/needle.md'])
})

test('AC-2.2.3 while a kept list is made anew the old one answers, and says that more may come', async t => {
  const { ask, go, place } = await opened(t, dir => `case "$*" in *--max-depth*) printf 'README.md\\0'; exit 0;; esac
while [ -e "${dir}/hold" ] && [ ! -e "${dir}/go" ]; do sleep 0.05; done
printf 'README.md\\0'
[ -e "${dir}/hold" ] && printf 'new/README.md\\0'
exit 0
`, { soon: 100, wait: 20_000, quick: 0, fresh: 0 })
  // The first list has to be whole; starting the stand-in can take longer than `soon`.
  let kept = { incomplete: true }
  for (let tries = 0; tries < 100 && kept.incomplete; tries++) kept = await ask('files.searchPaths', { query: 'README' })
  assert.deepEqual([names(kept), kept.incomplete], [['README.md'], undefined])
  writeFileSync(path.join(place.dir, 'hold'), '')
  await pause(20)
  const began = performance.now(), old = await ask('files.searchPaths', { query: 'README' })
  assert.deepEqual([names(old), old.incomplete], [['README.md'], true])
  assert.ok(performance.now() - began < 10_000)
  go()
  let found = old
  for (let tries = 0; tries < 100 && found.files.length < 2; tries++) { await pause(20); found = await ask('files.searchPaths', { query: 'README' }) }
  assert.deepEqual(names(found), ['README.md', 'new/README.md'])
})

/** What the stand-in lists, from files that are there before it starts; the upper folders hold nothing. */
const listsFiles = dir => `case "$*" in *--max-depth*) exit 0;; esac
if [ -e "${dir}/hold" ]; then exec cat "${dir}/later"; fi
exec cat "${dir}/first"
`
const many = (count, name) => Array.from({ length: count }, (_, at) => name(at) + '\0').join('')

test('AC-2.2.3 names shown from a whole list stay until the newer list is looked through', async t => {
  // One slice of names per question, as on a busy machine; the best name comes last.
  const { ask, place } = await opened(t, listsFiles, { soon: 1, wait: 20_000, quick: 0, fresh: 1500 })
  const list = many(90_000, at => `a/readme-part-${at}.md`) + 'zz/README\0'
  writeFileSync(path.join(place.dir, 'first'), list)
  writeFileSync(path.join(place.dir, 'later'), list + 'zz/new/README\0')
  const question = () => ask('files.searchPaths', { query: 'README' })
  let found = { incomplete: true }
  for (let tries = 0; tries < 400 && found.incomplete; tries++) found = await question()
  assert.deepEqual([names(found)[0], found.totalCount, found.incomplete], ['zz/README', 90_001, undefined])
  writeFileSync(path.join(place.dir, 'hold'), '')
  await pause(1600)
  const seen = new Set()
  for (let tries = 0; tries < 400 && !names(found).includes('zz/new/README'); tries++) {
    await pause(5)
    found = await question()
    seen.add(`${names(found)[0]} of ${found.totalCount}`)
  }
  assert.deepEqual([...seen], ['zz/README of 90001', 'zz/README of 90002'])
})

test('AC-2.2.3 an answer from a list that was replaced meanwhile says that more may come', async t => {
  const { ask, place } = await opened(t, listsFiles, { soon: 60_000, wait: 60_000, quick: 0, fresh: 0 })
  writeFileSync(path.join(place.dir, 'first'), many(1_500_000, at => `a/some/folder/further/down/part-${at}.md`) + 'zz/README\0')
  writeFileSync(path.join(place.dir, 'later'), 'zz/README\0zz/new/README\0')
  assert.deepEqual(names(await ask('files.searchPaths', { query: 'README' })), ['zz/README'])
  writeFileSync(path.join(place.dir, 'hold'), '')
  // The short new list is there long before the old one is looked through for this name.
  const found = await ask('files.searchPaths', { query: 'readme' })
  assert.deepEqual([names(found), found.incomplete], [['zz/README', 'zz/new/README'], undefined])
})

// One matching file at once, the other only when `go` exists; as the search tool writes them.
const lines = file => [{ type: 'begin', data: { path: { text: './' + file } } },
  { type: 'match', data: { path: { text: './' + file }, lines: { text: 'a needle\n' }, line_number: 1 } },
  { type: 'end', data: { path: { text: './' + file }, binary_offset: null } }].map(row => JSON.stringify(row)).join('\n')
const slowSearch = dir => `echo $$ >> "${dir}/pids"
cat <<'END'
${lines('top.md')}
END
while [ ! -e "${dir}/go" ]; do sleep 0.05; done
cat <<'END'
${lines('early.md')}
END
`

test('AC-2.2.4 what is found is sent while the search goes on; the whole answer comes last', async t => {
  const { subscribe, put, go } = await opened(t, slowSearch)
  put('early.md', 'a needle\n')
  const { answers } = subscribe('files.search', { query: 'needle', batches: true })
  const [first] = await until(() => answers.length && answers)
  assert.deepEqual([first.ok, names(first.result), first.result.totalMatches, first.result.incomplete], [true, ['top.md'], 1, true])
  assert.deepEqual(first.result.files[0].matches[0], { line: 1, column: 3, matchLength: 6, lineContent: 'a needle' })
  await pause(300)
  assert.equal(answers.length, 1)
  go()
  const last = (await until(() => answers.some(answer => !answer.result.incomplete) && answers)).at(-1).result
  assert.deepEqual([names(last), last.totalMatches, last.truncated, 'incomplete' in last], [['early.md', 'top.md'], 2, false, false])
})

test('AC-2.2.4 a page that did not ask for parts gets one answer', async t => {
  const { subscribe, put, go } = await opened(t, slowSearch)
  put('early.md', 'a needle\n')
  const { answers } = subscribe('files.search', { query: 'needle' })
  await pause(600)
  assert.equal(answers.length, 0)
  go()
  await until(() => answers.length)
  assert.deepEqual([answers.length, names(answers[0].result)], [1, ['early.md', 'top.md']])
})

test('AC-2.2.4 a search that ran out of time says so, apart from one with as many matches as are shown', async t => {
  const nothing = await opened(t, () => 'exec sleep 60\n', undefined, { searchTimeout: 300 })
  const empty = await nothing.ask('files.search', { query: 'needle' })
  assert.deepEqual([empty.totalMatches, empty.truncated, empty.stoppedBy], [0, true, 'time'])
  const some = await opened(t, dir => `${slowSearch(dir).split('while')[0]}exec sleep 60\n`, undefined, { searchTimeout: 6000 })
  // Long enough for the first line to come on a busy Mac: with 1.5 seconds it came too late when other work ran.
  const part = await some.ask('files.search', { query: 'needle' })
  assert.deepEqual([part.totalMatches, part.truncated, part.stoppedBy], [1, true, 'time'])
  some.put('early.md', 'a needle\n')
  const full = await opened(t, slowSearch)
  full.put('early.md', 'a needle\n'); full.go()
  assert.equal((await full.ask('files.search', { query: 'needle', maxResults: 1 })).stoppedBy, 'limit')
  assert.equal('stoppedBy' in await full.ask('files.search', { query: 'needle' }), false)
})

test('AC-2.2.4 the search process ends when the page gives up, and nothing more is sent', async t => {
  const { subscribe, pids } = await opened(t, dir => `${slowSearch(dir).split('while')[0]}exec sleep 60\n`)
  const { answers, close } = subscribe('files.search', { query: 'needle', batches: true })
  await until(() => answers.length)
  const [pid] = pids()
  assert.ok(alive(pid))
  close()
  await until(() => !alive(pid))
  assert.equal(answers.length, 1)
})

test('AC-2.2.4 with the real search tool every file comes in one part, and the parts are the answer', { skip: missing }, async t => {
  const { subscribe, put } = await opened(t)
  for (let at = 0; at < 60; at++) put(`d${at % 7}/f${at}.txt`, 'needle\nneedle needle\n')
  const { answers } = subscribe('files.search', { query: 'needle', batches: true })
  const last = (await until(() => answers.some(answer => !answer.result.incomplete) && answers)).at(-1).result
  const parts = answers.slice(0, -1).flatMap(answer => names(answer.result))
  assert.deepEqual([last.files.length, last.totalMatches, last.truncated], [60, 180, false])
  assert.equal(new Set(parts).size, parts.length)
  assert.deepEqual(parts.filter(name => !names(last).includes(name)), [])
  // The number asked for is a limit on both together.
  const few = subscribe('files.search', { query: 'needle', batches: true, maxResults: 5 })
  const cut = (await until(() => few.answers.some(answer => !answer.result.incomplete) && few.answers)).at(-1).result
  assert.deepEqual([cut.totalMatches, cut.truncated], [5, true])
  assert.ok(few.answers.slice(0, -1).reduce((sum, answer) => sum + answer.result.totalMatches, 0) <= 5)
})

test('AC-2.2.4 a slow pattern gets one second for the whole search, not for every part', async t => {
  const { root, put } = await opened(t)
  // As long a line as this machine needs a good tenth of a second to give up on; the best of three, as others use it too.
  const once = text => { const began = performance.now(); /x|(a+)+b/gu.exec(text); return performance.now() - began }
  const cost = text => Math.min(once(text), once(text), once(text))
  let slow = 'a'.repeat(16)
  while (cost(slow) < 120) slow += 'a'
  const parts = Array.from({ length: 16 }, (_, at) => [{ file: `f${at}.txt`, line: 1, text: 'x' + slow }])
  for (const [{ file, text }] of parts) put(file, text + '\n')
  const crawler = { async search(_root, _p, { found }) {
    for (const rows of parts) { found(rows); await pause(250) }
    return {}
  } }
  const answer = await searchText(null, root, { query: 'x|(a+)+b', useRegex: true }, { crawler, partial() {} })
  const lengths = Object.fromEntries(answer.files.map(file => [file.relativePath, file.matches[0].matchLength]))
  // The first are marked where they match; once the second is used up the whole line stands for the place.
  assert.deepEqual([answer.files.length, lengths['f0.txt'], lengths['f15.txt']], [16, 1, slow.length + 1])
})
