import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const renderer = path.join(repo, 'desktop/src/renderer')
const read = name => readFileSync(path.join(repo, name), 'utf8')
const catalogs = ['en', 'zh', 'zh-Hant'].map(lang =>
  JSON.parse(read(`desktop/src/renderer/src/i18n/locales/${lang}.json`)))
const identityDir = path.join(renderer, 'src/components/murcott-identity')
const MIT = `MIT License

Copyright (c) 2026 AFK-surf contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`
const leaves = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) =>
  typeof value === 'object' ? leaves(value, prefix + key + '.') : [[prefix + key, value]])

test('the old white cat and its words are gone, while the project panel words remain', () => {
  for (const file of ['src/components/onboarding/landing/OrchardCat.tsx',
    'src/components/onboarding/landing/welcome-scene.ts', 'src/web/local-wake.css']) {
    assert.equal(existsSync(path.join(renderer, file)), false, file)
  }
  for (const file of readdirSync(renderer, { recursive: true, withFileTypes: true })) {
    assert.doesNotMatch(file.name, /orchard/i)
    if (file.isFile()) assert.doesNotMatch(readFileSync(path.join(file.parentPath, file.name)).toString(), /orchard/i, file.name)
  }
  const projectPanels = [
    { title: 'Customize panels', scope: 'This project', inherit: 'Default', show: 'Show', hide: 'Hide', defaults: 'Defaults for all projects' },
    {"title": "自定义面板", "scope": "当前项目", "inherit": "沿用", "show": "显示", "hide": "隐藏", "defaults": "所有项目的默认设置"},
    {"title": "自訂面板", "scope": "目前專案", "inherit": "沿用", "show": "顯示", "hide": "隱藏", "defaults": "所有專案的預設值"}
  ]
  catalogs.forEach((catalog, i) => assert.deepEqual(catalog.projectPanels, projectPanels[i]))
})

test('all three identity catalogs have the same nonempty leaves and no donor name', () => {
  const expected = leaves(catalogs[0].identity).map(([key]) => key).sort()
  assert.ok(expected.length > 20)
  for (const catalog of catalogs) {
    const entries = leaves(catalog.identity)
    assert.deepEqual(entries.map(([key]) => key).sort(), expected)
    for (const [key, value] of entries) {
      assert.equal(typeof value, 'string', key)
      assert.ok(value.trim(), key)
      assert.doesNotMatch(value, /\bZan\b/i)
    }
  }
})

test('every identity key used in the opening has words in each catalog', () => {
  const keys = new Set()
  for (const file of readdirSync(identityDir).filter(name => /\.tsx?$/.test(name))) {
    for (const match of readFileSync(path.join(identityDir, file), 'utf8').matchAll(/['"]identity\.([\w.]+)['"]/g)) keys.add(match[1])
  }
  assert.ok(keys.size > 20)
  for (const catalog of catalogs) {
    const available = new Set(leaves(catalog.identity).map(([key]) => key))
    for (const key of keys) assert.ok(available.has(key), key)
  }
})

test('the existing notices remain and the donor has a full MIT notice', () => {
  const notice = read('THIRD_PARTY.md')
  assert.deepEqual([...notice.matchAll(/^## (.+)$/gm)].map(m => m[1]), [
    'Lucide 0.468.0', 'Terminal themes', 'Or' + 'ca', 'Alma', 'herdr-core', 'heic-to 1.6.7',
    'hosted-git-info 9.0.3', 'ripgrep', 'Smaller parts of desktop/', 'Zan'
  ])
  const donor = notice.split('## Zan\n')[1]
  assert.match(donor, /https:\/\/github\.com\/AFK-surf\/zan, commit 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7/)
  assert.ok(donor.includes(MIT))
})

test('the palette lists the replay action and the shell carries its new file', () => {
  assert.match(read('desktop/src/renderer/src/components/cmd-j/quick-actions.ts'), /getFirstRunQuickAction\(\)/)
  assert.match(read('shell/window/app/electron-builder.config.cjs'), /shell\/window\/\{[^}]*\bfirst-run\b[^}]*\}\.mjs/)
  assert.match(read('tools/fingerprint.mjs'), /shell\/window\/\{[^}]*\bfirst-run\b[^}]*\}\.mjs/)
})
