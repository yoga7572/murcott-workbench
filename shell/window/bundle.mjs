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

// What macOS shows when it asks, by the key of the permission: English, Traditional and Simplified Chinese.
// The three folders are for Murcott.app as well. The others are the backend's alone: whatever runs in a
// terminal asks in its name, and macOS ends a program that wants something without a reason here. The list
// is that of the backend's own releases (distribution/macos-Info.plist in its sources).
const projects = 'Terminals and coding tools you run in Murcott work on projects you keep in your ', wants = 'A program you run in a Murcott terminal wants to '
const hant = '你在 Murcott 終端裡跑的程式要', hans = '你在 Murcott 终端里运行的程序要'
const FOLDERS = {
  NSDesktopFolderUsageDescription: [projects + 'Desktop folder.', hant + '用你放在「桌面」的專案。', hans + '使用你放在“桌面”的项目。'],
  NSDocumentsFolderUsageDescription: [projects + 'Documents folder.', hant + '用你放在「文件」的專案。', hans + '使用你放在“文稿”的项目。'],
  NSDownloadsFolderUsageDescription: [projects + 'Downloads folder.', hant + '用你放在「下載項目」的專案。', hans + '使用你放在“下载”的项目。']
}
const calendars = [wants + 'use your calendars.', hant + '用你的行事曆。', hans + '使用你的日历。']
const reminders = [wants + 'use your reminders.', hant + '用你的提醒事項。', hans + '使用你的提醒事项。']
const REASONS = {
  ...FOLDERS,
  NSNetworkVolumesUsageDescription: [wants + 'read and change files on a network drive.', hant + '讀寫網路磁碟上的檔案。', hans + '读写网络磁盘上的文件。'],
  NSRemovableVolumesUsageDescription: [wants + 'read and change files on an external drive.', hant + '讀寫外接磁碟上的檔案。', hans + '读写外接磁盘上的文件。'],
  NSLocalNetworkUsageDescription: [wants + 'reach devices and services on your local network.', hant + '連到區域網路上的裝置和服務。', hans + '连接本地网络上的设备和服务。'],
  NSAppleEventsUsageDescription: [wants + 'control another app.', hant + '控制其他 App。', hans + '控制其他 App。'],
  NSMicrophoneUsageDescription: [wants + 'use the microphone.', hant + '用麥克風。', hans + '使用麦克风。'],
  NSCameraUsageDescription: [wants + 'use the camera.', hant + '用相機。', hans + '使用摄像头。'],
  NSBluetoothAlwaysUsageDescription: [wants + 'use Bluetooth.', hant + '用藍牙。', hans + '使用蓝牙。'],
  NSContactsUsageDescription: [wants + 'use your contacts.', hant + '用你的聯絡人資料。', hans + '使用你的通讯录。'],
  NSCalendarsUsageDescription: calendars, NSCalendarsFullAccessUsageDescription: calendars,
  NSRemindersUsageDescription: reminders, NSRemindersFullAccessUsageDescription: reminders,
  NSPhotoLibraryUsageDescription: [wants + 'use your photos.', hant + '用你的照片。', hans + '使用你的照片。'],
  NSSystemAdministrationUsageDescription: [wants + 'administer this Mac.', hant + '管理這台 Mac。', hans + '管理这台 Mac。']
}
const inLanguage = (reasons, n) => Object.fromEntries(Object.entries(reasons).map(([key, words]) => [key, words[n]]))
export const FOLDER_REASONS = inLanguage(FOLDERS, 0)

/** The Chinese words, by where macOS looks for them in a bundle's Resources. */
const chinese = reasons => Object.fromEntries(['zh-Hant', 'zh-Hans'].map((language, n) => [`${language}.lproj/InfoPlist.strings`,
  Object.entries(inLanguage(reasons, n + 1)).map(([key, value]) => `"${key}" = "${value}";\n`).join('')]))
export const FOLDER_STRINGS = chinese(FOLDERS)

// Nothing in here may change from one Murcott to the next without need: a change is signed anew, and macOS
// ties its answer to that signature. `source` is the hash of the program before signing, which changes it.
function infoPlist(source) {
  const text = { CFBundleIdentifier: 'app.murcott.terminals', CFBundleName: 'Murcott', CFBundleDisplayName: 'Murcott',
    CFBundleExecutable: 'herdr-core', CFBundlePackageType: 'APPL', CFBundleInfoDictionaryVersion: '6.0',
    // Without it a Mac in English, or any other language, is told in Chinese.
    CFBundleDevelopmentRegion: 'en',
    CFBundleShortVersionString: '1', CFBundleVersion: '1', ...inLanguage(REASONS, 0), MurcottSourceSHA256: source }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>LSUIElement</key><true/>
${Object.entries(text).map(([key, value]) => `  <key>${key}</key><string>${value}</string>`).join('\n')}
</dict></plist>
`
}

// Everything in the bundle besides the program and the signature.
const textsOf = source => Object.entries({ 'Info.plist': infoPlist(source),
  ...Object.fromEntries(Object.entries(chinese(REASONS)).map(([file, text]) => ['Resources/' + file, text])) })

/** The bundle at `target` holds the program whose hash was `source` and the words above, whole and signed. */
export async function isBundleOf(target, source) {
  try {
    for (const [file, text] of textsOf(source)) if (readFileSync(path.join(target, 'Contents', file), 'utf8') !== text) return false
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
  for (const [file, text] of textsOf(source)) {
    mkdirSync(path.dirname(path.join(fresh, 'Contents', file)), { recursive: true, mode: 0o700 })
    writeFileSync(path.join(fresh, 'Contents', file), text)
  }
  await run('/usr/bin/codesign', ['--force', '--sign', '-', fresh])
  if (existsSync(target)) renameSync(target, old)
  renameSync(fresh, target)
  rmSync(old, { recursive: true, force: true })
}
