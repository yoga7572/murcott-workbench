// The colours of the terminals are files: the ones that come with Murcott and the person's own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHIPPED, listThemes, readThemeFolder } from '../core/settings/themes.mjs'
import { startHost } from '../core/rpc/main.mjs'
import { openSettings } from '../core/settings/store.mjs'
import { websocket } from './rpc-socket-fixture.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
function folder(t, files = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'themes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
  return dir
}
// A theme whose background says which one it is.
const theme = (background, more = '') => Array.from({ length: 16 }, (_, i) => `palette = ${i}=#0000${(i + 16).toString(16)}`).join('\n') +
  `\nbackground = ${background}\nforeground = #111111\n${more}`
const names = list => list.themes.map(t => `${t.place} ${t.name} ${t.colors.background}`).sort()

test('every theme that comes with Murcott can be read, and README.md says where it is from and under which licence', async () => {
  const { themes, unreadable } = await readThemeFolder(SHIPPED)
  assert.deepEqual(unreadable, [])
  const readme = readFileSync(path.join(SHIPPED, 'README.md'), 'utf8')
  const listed = [...readme.matchAll(/^\| ([^|]+?) \| \[[^\]]+\]\(https:[^)]+\) \| MIT, © [^|]+ \|/gm)].map(m => m[1]).sort()
  assert.deepEqual(listed, themes.map(t => t.name).sort())
})

test('the defaults are Flexoki Light, Catppuccin Mocha and 12 pixels, and both are files that come along', async t => {
  const settings = openSettings({ path: ':memory:' }); t.after(() => settings.close())
  const { terminalThemeLight, terminalThemeDark, terminalFontSize, terminalUseSeparateLightTheme } = settings.wire()
  assert.deepEqual({ terminalThemeLight, terminalThemeDark, terminalFontSize, terminalUseSeparateLightTheme },
    { terminalThemeLight: 'Flexoki Light', terminalThemeDark: 'Catppuccin Mocha', terminalFontSize: 12, terminalUseSeparateLightTheme: true })
  const { themes } = await listThemes(), at = name => themes.find(x => x.name === name).colors
  const { background, foreground, red, brightBlue } = at(terminalThemeLight)
  assert.deepEqual({ background, foreground, red, brightBlue }, { background: '#fffcf0', foreground: '#403e3c', red: '#af3029', brightBlue: '#3aa99f' })
  assert.equal(at(terminalThemeDark).background, '#1e1e2e')
  assert.equal(at(terminalThemeDark).blue, '#89b4fa')
})

test('the list is both folders together, the person\'s file wins on the same name, and a broken one is named, not offered', async t => {
  const shipped = folder(t, { One: theme('#aaaaaa'), Two: theme('#bbbbbb'), Three: theme('#cccccc'), 'README.md': 'notes' })
  const own = folder(t, { Two: theme('#222222', 'split-divider-color = #123456\npalette-generate = false\nnonsense\n'), 'Mine.ghostty': '\uFEFF' + theme('333333').replaceAll('\n', '\r\n'),
    Three: theme('#444444').replace('palette = 3=#000013\n', '').replace('foreground = #111111', 'foreground = light'), Picture: '\x89PNG\0', '.DS_Store': 'x' })
  mkdirSync(path.join(own, 'older'))
  const list = await listThemes({ shipped, own })
  assert.deepEqual(names(list), ['own Mine #333333', 'own Two #222222', 'shipped One #aaaaaa', 'shipped Three #cccccc'])
  assert.deepEqual(list.unreadable.map(({ file, place, missing }) => [file, place, missing.length > 2 ? 'all' : missing]),
    [['Picture', 'own', 'all'], ['Three', 'own', ['foreground', 'palette 3']]])
  assert.equal(list.folder, own)
  assert.deepEqual(names(await listThemes({ shipped, own: path.join(own, 'not there') })).length, 3)
})

test('a page asks the running host, which reads the state folder each time', async t => {
  const dir = folder(t), state = path.join(dir, 'state')
  mkdirSync(path.join(dir, 'static')); writeFileSync(path.join(dir, 'static/index.html'), '<!doctype html>')
  const started = await startHost({ token: 'themes-test-token', staticDir: path.join(dir, 'static'), stateDir: state })
  t.after(() => started.close())
  const { ask, next } = await websocket(t, { port: started.port, url: `ws://127.0.0.1:${started.port}/rpc?t=themes-test-token` }, `http://127.0.0.1:${started.port}`)
  ask({ id: '1', method: 'terminalThemes.list' })
  const first = (await next()).result
  assert.equal(first.folder, path.join(state, 'themes'))
  assert.ok(first.themes.length >= 2 && first.themes.every(x => x.place === 'shipped'))
  writeFileSync(path.join(state, 'themes/Mine'), theme('#010203')) // the folder is there to put it in
  ask({ id: '2', method: 'terminalThemes.list' })
  assert.deepEqual((await next()).result.themes.filter(x => x.place === 'own').map(x => x.name), ['Mine'])
})

test('a theme and a size the person chose stay over a restart; the name of a theme that is gone is no error', t => {
  const file = path.join(folder(t), 'settings.sqlite')
  let settings = openSettings({ path: file })
  settings.update({ terminalThemeLight: 'Builtin Tango Light', terminalThemeDark: 'Taste', terminalFontSize: 14 })
  settings.close(); settings = openSettings({ path: file }); t.after(() => settings.close())
  const { terminalThemeLight, terminalThemeDark, terminalFontSize } = settings.load().settings
  assert.deepEqual([terminalThemeLight, terminalThemeDark, terminalFontSize], ['Builtin Tango Light', 'Taste', 14])
})

test('add-themes copies a folder of themes, leaves out what comes along anyway, and overwrites nothing', t => {
  const from = folder(t, { Sea: theme('#000101'), Sky: theme('#000202'), Broken: 'background = #fff', 'Flexoki Light': readFileSync(path.join(SHIPPED, 'Flexoki Light'), 'utf8').replace(/^#.*\n/gm, '') })
  const to = folder(t, { Sky: theme('#999999') })
  const run = () => execFileSync(process.execPath, [path.join(root, 'tools/add-themes.mjs'), from, to], { encoding: 'utf8' })
  const said = run()
  assert.deepEqual(readdirSync(to).sort(), ['Sea', 'Sky'])
  assert.match(readFileSync(path.join(to, 'Sky'), 'utf8'), /#999999/)
  assert.match(said, /copied +Sea\n/); assert.match(said, /comes with Murcott +Flexoki Light\n/)
  assert.match(said, /kept, is different +Sky\n/); assert.match(said, /not a usable theme +Broken: missing foreground, palette 0/)
  assert.match(run(), /already there +Sea\n/)
})
