// Copies terminal theme files into the person's own themes folder, where Murcott lists them.
//
//   node tools/add-themes.mjs <folder with theme files> [<themes folder>]
//
// Without the second folder they go to the one Settings names under Terminal themes. A theme that comes
// with Murcott in the same colours is not copied, and a file that is already there is never overwritten.
import { constants, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { SHIPPED, ownThemes, readThemeFolder } from '../core/settings/themes.mjs'
import { homeOf, placesOf } from '../shell/window/home.mjs'

const [from, given] = process.argv.slice(2)
if (!from || !existsSync(from) || !statSync(from).isDirectory()) {
  console.error('usage: node tools/add-themes.mjs <folder with theme files> [<themes folder>]')
  process.exit(64)
}
// The window gives its host the folder "host" inside its state (shell/window/main.mjs).
const to = given ? path.resolve(given)
  : ownThemes(path.join(process.env.MURCOTT_WINDOW_STATE ?? placesOf(homeOf()).window, 'host'))
const text = colors => JSON.stringify(Object.entries(colors ?? {}).sort())
const same = (a, b) => text(a) === text(b)

const { themes, unreadable } = await readThemeFolder(from)
const shipped = await readThemeFolder(SHIPPED)
mkdirSync(to, { recursive: true, mode: 0o700 })
const there = await readThemeFolder(to)
const colorsIn = (folder, name) => folder.themes.find(theme => theme.name === name)?.colors
for (const { name, file, colors } of themes) {
  if (same(colorsIn(shipped, name), colors)) { console.log(`comes with Murcott   ${name}`); continue }
  const had = colorsIn(there, name)
  if (had || existsSync(path.join(to, file))) { console.log(`${same(had, colors) ? 'already there       ' : 'kept, is different  '} ${name}`); continue }
  copyFileSync(path.join(from, file), path.join(to, file), constants.COPYFILE_EXCL)
  console.log(`copied               ${name}`)
}
for (const { file, missing } of unreadable) console.log(`not a usable theme   ${file}${missing ? ': missing ' + missing.join(', ') : ''}`)
console.log(`\n${to}`)
