// The themes a terminal can be drawn in. They are files in the format of the Ghostty terminal, in two
// folders: the one that comes with Murcott (themes/ beside core/) and the person's own, in the state
// folder. On the same name the person's file wins. The folders are read each time somebody asks.
import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseTerminalThemeFile } from './lib/settings-lib.generated.mjs'

export const SHIPPED = fileURLToPath(new URL('../../themes', import.meta.url))
const LARGEST = 64 * 1024 // a theme is about 500 bytes
const NOTES = /^\.|\.md$/i // .DS_Store, README.md
const NAME = 256 // as long as the setting that keeps it may be

export const themeName = file => file.replace(/\.ghostty$/i, '')
export const ownThemes = stateDir => stateDir ? path.join(path.resolve(stateDir), 'themes') : null

/** One folder: { themes: [{ name, file, colors }], unreadable: [{ file, missing? }] }. One that is not there is empty. */
export async function readThemeFolder(folder) {
  const themes = [], unreadable = [], names = new Set()
  let files
  try { files = (await readdir(folder)).filter(file => !NOTES.test(file)).sort() } catch (error) {
    if (error.code !== 'ENOENT') console.error(`murcott themes: ${error.message}`)
    return { themes, unreadable }
  }
  for (const file of files) {
    const at = path.join(folder, file), name = themeName(file)
    let content
    try {
      const about = await stat(at)
      if (about.isDirectory()) continue
      // A colon would read as the name of a plugin's theme or an imported one.
      if (!about.isFile() || about.size > LARGEST || !name || name.length > NAME || /^(plugin|custom):/.test(name)) throw Error('not a theme file')
      content = parseTerminalThemeFile(await readFile(at, 'utf8'))
    } catch { unreadable.push({ file }); continue }
    if (content.missing) unreadable.push({ file, missing: content.missing })
    else if (!names.has(name)) { names.add(name); themes.push({ name, file, colors: content.colors }) }
  }
  return { themes, unreadable }
}

export async function listThemes({ shipped = SHIPPED, own = null } = {}) {
  const ours = await readThemeFolder(shipped), theirs = own ? await readThemeFolder(own) : { themes: [], unreadable: [] }
  const byName = new Map()
  for (const [place, from] of [['shipped', ours], ['own', theirs]])
    for (const { name, colors } of from.themes) byName.set(name, { name, place, colors })
  return {
    themes: [...byName.values()],
    unreadable: [...theirs.unreadable.map(u => ({ ...u, place: 'own' })), ...ours.unreadable.map(u => ({ ...u, place: 'shipped' }))],
    folder: own
  }
}

export function registerThemesRpc(host, { own = null, shipped = SHIPPED } = {}) {
  host.method('terminalThemes.list', async () => {
    // Made here so that the folder Settings names is there to put a file in.
    if (own) await mkdir(own, { recursive: true, mode: 0o700 }).catch(error => console.error(`murcott themes: ${error.message}`))
    return listThemes({ shipped, own })
  })
}
