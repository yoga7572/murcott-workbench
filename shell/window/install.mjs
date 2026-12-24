// Puts the two programs the terminals need into <home>/bin and writes down their hashes. install-core.sh
// and Murcott.app both come through here. herdr-core goes into a bundle of its own (bundle.mjs).
//   node install.mjs <herdr-core> <murcott-term>
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findCore } from '../../core/terminal/core-process.mjs'
import { BUNDLE, PROGRAM, isBundleOf, writeBundle } from './bundle.mjs'
import { SESSION, coreEnv, homeOf, placesOf } from './home.mjs'

export const PROGRAMS = ['herdr-core', 'murcott-term']
const PLACES = { 'herdr-core': PROGRAM, 'murcott-term': 'murcott-term' }
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const problem = (error, program) => Object.assign(error, { program })

/** Whether the backend of this home runs. One that listens but does not answer properly runs, too. */
export const backendRuns = ({ home, env = process.env, find = findCore }) =>
  find({ session: SESSION, env: coreEnv(env, home) }).then(Boolean, () => true)

function copy(source, target) {
  // Under another name first: a program that runs now keeps its file.
  const fresh = target + '.new'
  rmSync(fresh, { force: true })
  copyFileSync(source, fresh)
  chmodSync(fresh, 0o700)
  renameSync(fresh, target)
}

/**
 * `from`: { 'herdr-core': file, 'murcott-term': file }. `inUse()`: true while the installed ones must stay
 * as they are; a program that is not there yet is put there all the same. macOS ties its answer about the
 * person's folders to the bundle of herdr-core and its signature, so one that is the same is never written
 * or signed again.
 * → { program: 'same' | 'installed' | 'replaced' | 'kept' }
 */
export async function installPrograms({ from, home, inUse = async () => false }) {
  const { bin } = placesOf(home), done = {}
  mkdirSync(bin, { recursive: true, mode: 0o700 })
  let busy = null
  for (const name of PROGRAMS) {
    const source = from[name], target = path.join(bin, PLACES[name]), there = existsSync(target), bundled = name === 'herdr-core'
    if (!existsSync(source)) {
      if (!there) throw problem(Error(`${name} is not there: ${source}`), name)
      done[name] = 'kept'
      continue
    }
    const wanted = hash(source)
    if (there && (bundled ? await isBundleOf(path.join(bin, BUNDLE), wanted) : wanted === hash(target))) { done[name] = 'same'; continue }
    if (there && (busy ??= await inUse())) { done[name] = 'kept'; continue }
    try {
      if (bundled) await writeBundle({ program: source, source: wanted, target: path.join(bin, BUNDLE) })
      else copy(source, target)
    } catch (error) { throw problem(error, name) }
    done[name] = there ? 'replaced' : 'installed'
  }
  // Where it was before it had a bundle. A backend that still runs from there starts its terminals with that file.
  const bare = path.join(bin, 'herdr-core')
  if (existsSync(bare) && !(busy ??= await inUse())) rmSync(bare)
  // The format of `shasum -c`.
  const sums = PROGRAMS.map(name => `${hash(path.join(bin, PLACES[name]))}  ${PLACES[name]}\n`).join(''), list = path.join(bin, 'SHA256SUMS')
  if (!existsSync(list) || readFileSync(list, 'utf8') !== sums) writeFileSync(list, sums, { mode: 0o600 })
  return done
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [core, term] = process.argv.slice(2).map(file => path.resolve(file)), home = homeOf()
    const done = await installPrograms({ from: { 'herdr-core': core, 'murcott-term': term }, home, inUse: () => backendRuns({ home }) })
    const { bin } = placesOf(home), kept = PROGRAMS.filter(name => done[name] === 'kept')
    if (kept.length) console.error(`murcott: not replaced while terminals run: ${kept.join(', ')}. Run shell/window/stop.sh first, then this again.`)
    console.log(bin + '\n' + readFileSync(path.join(bin, 'SHA256SUMS'), 'utf8').trimEnd())
  } catch (error) {
    console.error('murcott: ' + (error?.message ?? error))
    process.exitCode = 1
  }
}
