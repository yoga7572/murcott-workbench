// The terminal backend as a program with a name. macOS asks for the person's folders on behalf of the
// backend, not of the window: the backend gives up belonging to whoever started it. A bare program is
// asked for by its file name; one inside a bundle by the bundle, so it gets a small bundle that says Murcott.
//   <home>/bin/terminals/Murcott.app/Contents/MacOS/herdr-core
// The folder itself is called Murcott.app: macOS takes a bundle's shown name from its file name and passes
// over CFBundleDisplayName when the two differ.
import { execFile } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const BUNDLE = 'terminals/Murcott.app'
export const PROGRAM = BUNDLE + '/Contents/MacOS/herdr-core'

const why = 'Terminals and coding tools you run in Murcott work on projects you keep in your '
export const FOLDER_REASONS = {
  NSDesktopFolderUsageDescription: why + 'Desktop folder.',
  NSDocumentsFolderUsageDescription: why + 'Documents folder.',
  NSDownloadsFolderUsageDescription: why + 'Downloads folder.'
}

// Nothing in here may change from one Murcott to the next without need: a change is signed anew, and macOS
// ties its answer to that signature. `source` is the hash of the program before signing, which changes it.
export function infoPlist(source) {
  const text = { CFBundleIdentifier: 'app.murcott.terminals', CFBundleName: 'Murcott', CFBundleDisplayName: 'Murcott',
    CFBundleExecutable: 'herdr-core', CFBundlePackageType: 'APPL', CFBundleInfoDictionaryVersion: '6.0',
    CFBundleShortVersionString: '1', CFBundleVersion: '1', ...FOLDER_REASONS, MurcottSourceSHA256: source }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>LSUIElement</key><true/>
${Object.entries(text).map(([key, value]) => `  <key>${key}</key><string>${value}</string>`).join('\n')}
</dict></plist>
`
}

/** The bundle at `target` holds the program whose hash was `source`, whole and signed. */
export async function isBundleOf(target, source) {
  try {
    if (readFileSync(path.join(target, 'Contents/Info.plist'), 'utf8') !== infoPlist(source)) return false
    await run('/usr/bin/codesign', ['--verify', '--strict', target])
    return true
  } catch { return false }
}

/** Makes it beside the target and puts it there in one piece. Signed ad hoc: no certificate, no keychain. */
export async function writeBundle({ program, source, target }) {
  const fresh = target + '.new', old = target + '.old'
  for (const left of [fresh, old]) rmSync(left, { recursive: true, force: true })
  mkdirSync(path.join(fresh, 'Contents/MacOS'), { recursive: true, mode: 0o700 })
  const inside = path.join(fresh, 'Contents/MacOS/herdr-core')
  copyFileSync(program, inside)
  chmodSync(inside, 0o700)
  writeFileSync(path.join(fresh, 'Contents/Info.plist'), infoPlist(source))
  await run('/usr/bin/codesign', ['--force', '--sign', '-', fresh])
  if (existsSync(target)) renameSync(target, old)
  renameSync(fresh, target)
  rmSync(old, { recursive: true, force: true })
}
