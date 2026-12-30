// What Murcott.app carries must bring its licence texts along. This reads the pack list; it packs nothing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const repo = path.resolve(import.meta.dirname, '..')
const read = file => readFileSync(path.join(repo, file), 'utf8')
const configFile = path.join(repo, 'shell/window/app/electron-builder.config.cjs')

// The configuration itself, with stand-ins for what only a packing machine has: the four variables of
// pack-app.sh and the installed Electron.
function packList() {
  const real = createRequire(configFile), module = { exports: {} }
  const env = Object.fromEntries(['OUT', 'COMMIT', 'ICON'].map(name => ['MURCOTT_PACK_' + name, 'x']))
  const load = name => name.endsWith('electron/package.json') ? { version: '0.0.0' } : real(name)
  new Function('require', 'module', '__dirname', 'process', readFileSync(configFile, 'utf8'))(
    load, module, path.dirname(configFile), { env: { ...env, MURCOTT_CORE: '/x/core', MURCOTT_TERM: '/x/term' } })
  return module.exports
}
const { files, extraResources } = packList()

// Later patterns win, as in electron-builder.
function packed(file) {
  let carried = false
  for (const group of files.filter(entry => entry.from === repo && entry.to === '.')) for (const pattern of group.filter) {
    const not = pattern.startsWith('!')
    if (path.matchesGlob(file, not ? pattern.slice(1) : pattern)) carried = !not
  }
  return carried
}
const isFile = file => existsSync(file) && statSync(file).isFile()

for (const file of [
  'LICENSE', 'THIRD_PARTY.md', 'desktop/LICENSE', 'core/agent/LICENSE-alma',
  'desktop/resources/licenses/heic-to/LICENSE', 'desktop/resources/licenses/heic-to/GPL-3.0.txt',
  'desktop/resources/licenses/heic-to/README.md', 'desktop/resources/licenses/upcomputer-MIT.txt'
]) test('the app carries ' + file, () => {
  assert.ok(isFile(path.join(repo, file)), 'not in the repository')
  assert.ok(packed(file), 'not in the pack list')
})

test('the local results panel includes its source and both upstream notices', () => {
  const file = 'desktop/resources/licenses/upcomputer-MIT.txt'
  const index = read('THIRD_PARTY.md')
  const license = read(file)
  assert.ok(index.includes('https://github.com/krl-gr/upcomputer/tree/c9b87f679c9eb75456a23079f47e33cafdd9ef6b/'))
  assert.ok(index.includes('(' + file + ')'))
  assert.ok(license.includes('Copyright (c) 2026 T3 Tools Inc.'))
  assert.ok(license.includes('Copyright (c) 2026 Kirill Gurianov'))
  assert.ok(license.includes('Permission is hereby granted, free of charge'))
  assert.match(license, /OTHER DEALINGS IN THE\s+SOFTWARE\./)
})

test('the terminal program has its licence beside it', () => {
  const notice = extraResources.find(entry => entry.to === 'bin/herdr-core.LICENSE')
  assert.ok(notice, 'not in the pack list')
  assert.ok(isFile(notice.from), 'not in the repository')
  assert.match(readFileSync(notice.from, 'utf8'), /Apache License\s+Version 2\.0/)
})

const bundles = readdirSync(path.join(repo, 'core')).filter(name => existsSync(path.join(repo, 'core', name, 'build-lib.mjs')))
for (const name of bundles) test(`core/${name}/lib names whose code its bundles hold`, () => {
  const lib = `core/${name}/lib/`, file = lib + 'THIRD-PARTY.md'
  assert.ok(isFile(path.join(repo, file)), 'no notice')
  assert.ok(packed(file), 'not in the pack list')
  const notice = read(file), owner = read('desktop/LICENSE').match(/^Copyright .+$/m)[0]
  assert.ok(notice.includes(owner), 'the copyright line of desktop/LICENSE is missing')
  assert.match(notice, /desktop\/LICENSE/)
  for (const bundle of readdirSync(path.join(repo, lib)).filter(file => file.endsWith('.generated.mjs'))) {
    assert.ok(notice.includes(bundle), bundle + ' is not named')
    const packages = new Set([...read(lib + bundle).matchAll(/^\/\/ desktop\/node_modules\/\.pnpm\/([^/]+)@([^/@]+)\//gm)].map(hit => hit[1] + ' ' + hit[2]))
    for (const used of packages) assert.ok(notice.includes(used), used + ' is not named')
  }
})
