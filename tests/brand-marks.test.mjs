import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// A mark that came with the sources this page was made from. No check of words sees a drawing.
test('no file carries the outline of another product\'s mark', () => {
  const outline = ['177.81311', '248.33334'].join(',')
  const found = spawnSync('git', ['grep', '-lF', outline], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' })
  assert.equal(found.status, 1, found.stdout + found.stderr)
})
