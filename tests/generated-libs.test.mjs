// The host runs five bundles that are built from the page's sources (core/*/lib/*.generated.mjs). A merge
// can change those sources without anybody building again, and the host then runs yesterday's rules.
// Each builder says with --check whether its bundle is what it would build now.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const builders = readdirSync(path.join(root, 'core'), { withFileTypes: true })
  .filter(d => d.isDirectory() && existsSync(path.join(root, 'core', d.name, 'build-lib.mjs'))).map(d => d.name).sort()
// The builders need the page's dependencies, which a bare checkout does not have.
const skip = existsSync(path.join(root, 'desktop', 'node_modules')) ? false : 'desktop/node_modules is not installed'

const run = name => new Promise(done => execFile(process.execPath, [path.join(root, 'core', name, 'build-lib.mjs'), '--check'],
  { cwd: root, timeout: 120_000 }, (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, said: stdout + stderr })))

test('every bundle the host runs has a builder that is looked at here', () => {
  assert.deepEqual(builders, ['items', 'repo', 'rooms', 'session', 'settings'])
})

for (const name of builders) {
  test(`core/${name}: the bundle is what its sources build now`, { skip }, async () => {
    const { code, said } = await run(name)
    assert.equal(code, 0, said)
    assert.doesNotMatch(said, /stale/)
  })
}

test('no bundle names the folder it was built in', () => {
  for (const name of builders) {
    const dir = path.join(root, 'core', name, 'lib')
    for (const file of readdirSync(dir).filter(f => f.endsWith('.generated.mjs'))) {
      const strayed = readFileSync(path.join(dir, file), 'utf8').split('\n').filter(line => /^(\/\/ |\s*")\.\.\//.test(line))
      assert.deepEqual(strayed.slice(0, 3), [], file)
    }
  }
})
