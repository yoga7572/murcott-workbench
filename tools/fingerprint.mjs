// The exact product files shipped by electron-builder, not the source of the built page.
// The licence texts outside core/, THIRD_PARTY.md and package.json are metadata and do not enter the fingerprint.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const REPO = path.resolve(import.meta.dirname, '..')
export const PARTS = ['page', 'core', 'shell', 'rest', 'herdr-core', 'murcott-term', 'rg']
const RG = 'desktop/node_modules/@vscode/ripgrep-universal/bin/darwin-arm64/rg'
const ELECTRON_PACKAGE = 'desktop/node_modules/electron/package.json'
const ELECTRON_PLIST = 'Contents/Frameworks/Electron Framework.framework/Resources/Info.plist'
const VERSION = value => typeof value === 'string' && value.trim() === value && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/.test(value)
export const PACK_FILTERS = [
  'shell/window/{main,desk,home,packed,install,trouble,backend,as-node,bundle,words,first-run,onboarding}.mjs', 'shell/window/preload.cjs',
  'core/**/*', '!core/rpc/tape/record{,/**/*}', '!core/**/build-lib.mjs', '!core/**/README.md',
  'mods/workbench/{product,locale}.mjs', 'plugins/wasm-host.mjs', 'plugins/manual/**/*', 'sources/common.mjs',
  'desktop/out/window/**/*', 'themes/**/*', 'web/icon-512.png', 'LICENSE', 'THIRD_PARTY.md',
  'desktop/LICENSE', 'desktop/resources/licenses/**/*'
]
const shell = PACK_FILTERS[0].match(/\{([^}]+)\}/)[1].split(',').map(name => 'shell/window/' + name + '.mjs').concat(PACK_FILTERS[1])
const rest = ['mods/workbench/product.mjs', 'mods/workbench/locale.mjs', 'plugins/wasm-host.mjs', 'sources/common.mjs', 'web/icon-512.png']
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function missing(file, fix) { throw Error('Missing or unsupported ' + file + '; ' + fix) }
function fileHash(file, fix) {
  try { if (lstatSync(file).isFile()) return hash(readFileSync(file)) } catch {}
  return missing(file, fix)
}
export const programHash = file => fileHash(file, 'install the program or set its full path.')
function directory(root, relative, fix, omit = () => false) {
  const entries = []
  function visit(name) {
    if (omit(name) || path.basename(name) === '.DS_Store') return
    const file = path.join(root, name)
    let info
    try { info = lstatSync(file) } catch { missing(file, fix) }
    if (info.isDirectory()) for (const child of readdirSync(file)) visit(name + '/' + child)
    else if (info.isFile()) entries.push([name, fileHash(file, fix)])
    else missing(file, fix)
  }
  visit(relative)
  if (!entries.length) missing(path.join(root, relative), fix)
  return entries
}
function files(root, names, fix) { return names.map(name => [name, fileHash(path.join(root, name), fix)]) }
function digest(entries) { return hash(JSON.stringify(entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) }
function programs(repo) {
  try {
    const output = execFileSync('/bin/bash', ['-c', 'source "$1/shell/window/env.sh" && source "$1/shell/window/programs.sh" && printf "%s\\0%s\\0" "$core" "$term"', 'fingerprint', repo],
      { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return output.split('\0').slice(0, 2)
  } catch (error) {
    throw Error((error.stderr?.trim().split('\n')[0] || 'Cannot locate terminal programs') + '; install them or set MURCOTT_CORE and MURCOTT_TERM.')
  }
}
function electronVersion(repo, app) {
  const file = app ? path.resolve(app, ELECTRON_PLIST) : path.join(repo, ELECTRON_PACKAGE)
  let version
  try {
    const text = readFileSync(file, 'utf8')
    version = app ? text.match(/<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/)?.[1] : JSON.parse(text).version
  } catch {}
  if (!VERSION(version)) missing(file, app ? 'supply a complete packed App.' : 'install Electron in desktop/node_modules.')
  return version
}
export function fingerprint({ repo = REPO, app = null } = {}) {
  const root = app ? path.resolve(app, 'Contents/Resources/app') : repo
  const fix = app ? 'supply a complete packed App.' : 'restore the product files.'
  const pageFix = app ? fix : 'build the page first.'
  fileHash(path.join(root, 'desktop/out/window/local-index.html'), pageFix)
  const page = digest(directory(root, 'desktop/out/window', pageFix, name => name === 'desktop/out/window/built-from'))
  const core = digest(directory(root, 'core', fix, name => name === 'core/rpc/tape/record' || /(?:^|\/)(?:build-lib\.mjs|README\.md)$/.test(name)))
  const shellPrint = digest(files(root, shell, fix))
  const restPrint = digest([...files(root, rest, fix), ...directory(root, 'plugins/manual', fix), ...directory(root, 'themes', fix)])
  const [coreProgram, termProgram] = app ? ['herdr-core', 'murcott-term'].map(name => path.resolve(app, 'Contents/Resources/bin', name)) : programs(repo)
  const rg = fileHash(app ? path.resolve(app, 'Contents/Resources/bin/rg') : path.join(repo, RG),
    app ? fix : 'install the packaged ripgrep dependency in desktop/node_modules.')
  return { page, core, shell: shellPrint, rest: restPrint, 'herdr-core': programHash(coreProgram), 'murcott-term': programHash(termProgram),
    rg, electronVersion: electronVersion(repo, app) }
}
export function validPrint(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === PARTS.length + 1 && VERSION(value.electronVersion) &&
    PARTS.every(key => typeof value[key] === 'string' && /^[0-9a-f]{64}$/.test(value[key]))
}
export const differences = (before, after) => PARTS.filter(key => before?.[key] !== after?.[key])
export const samePrint = (a, b) => validPrint(a) && validPrint(b) && differences(a, b).length === 0

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2)
    if (args.length && (args.length !== 2 || args[0] !== '--app')) throw Error('usage: fingerprint.mjs [--app <Murcott.app>]')
    console.log(JSON.stringify(fingerprint({ app: args[1] })))
  } catch (error) { console.error(error.message.split('\n')[0]); process.exitCode = 1 }
}
