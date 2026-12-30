// Murcott.app for this Mac: the thin window, the host and the built page. tools/pack-app.sh runs it and
// signs what comes out. Nothing here belongs to the borrowed desktop shell's own configuration.
const fs = require('node:fs')
const path = require('node:path')

const repo = path.resolve(__dirname, '../../..'), modules = path.join(repo, 'desktop/node_modules')
const need = name => process.env[name] || (() => { throw Error(name + ' is not set; use tools/pack-app.sh') })()
const rg = path.join(modules, '@vscode/ripgrep-universal')
// The same words as the backend's own bundle, which is the one macOS asks for.
const { FOLDER_REASONS, FOLDER_STRINGS } = require('../bundle.mjs')
const trial = process.env.MURCOTT_PACK_TRIAL === '1'

module.exports = {
  appId: trial ? 'app.murcott.desktop.trial' : 'app.murcott.desktop',
  productName: 'Murcott',
  directories: { app: __dirname, output: need('MURCOTT_PACK_OUT') },
  electronVersion: require(path.join(modules, 'electron/package.json')).version,
  electronDist: path.join(modules, 'electron/dist'),
  electronLanguages: ['en', 'zh_CN', 'zh_TW'],
  // Files, not an archive: the app's own program runs them as Node, some in threads and child processes.
  asar: false,
  extraMetadata: { commit: need('MURCOTT_PACK_COMMIT'), ...(trial ? { murcottTrial: true } : {}) },
  // There are no dependencies. This also keeps every package manager out of it.
  beforeBuild: async () => false,
  // The Chinese words. Electron brings empty folders of the older names, which macOS may take first: they get the words too.
  afterPack: async ({ appOutDir }) => {
    const older = { 'zh-Hant': 'zh_TW', 'zh-Hans': 'zh_CN' }
    for (const [file, text] of Object.entries(FOLDER_STRINGS)) for (const name of [file, file.replace(/^[^.]+/, language => older[language])]) {
      const target = path.join(appOutDir, 'Murcott.app/Contents/Resources', name)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, text)
    }
  },
  publish: null,
  // The same places as in the repository, so nothing has to look for its files differently.
  files: [
    'package.json',
    { from: repo, to: '.', filter: [
      'shell/window/{main,desk,home,packed,install,trouble,backend,as-node,bundle,words,first-run,onboarding}.mjs', 'shell/window/preload.cjs',
      'core/**/*', '!core/rpc/tape/record{,/**/*}', '!core/**/build-lib.mjs', '!core/**/README.md',
      'mods/workbench/{product,locale}.mjs', 'plugins/wasm-host.mjs', 'plugins/manual/**/*', 'sources/common.mjs',
      'desktop/out/window/**/*', 'themes/**/*', 'web/icon-512.png', 'LICENSE', 'THIRD_PARTY.md',
      'desktop/LICENSE', 'desktop/resources/licenses/**/*'
    ] }
  ],
  extraResources: [
    { from: need('MURCOTT_CORE'), to: 'bin/herdr-core' },
    { from: path.join(__dirname, 'herdr-core.LICENSE'), to: 'bin/herdr-core.LICENSE' },
    { from: need('MURCOTT_TERM'), to: 'bin/murcott-term' },
    { from: path.join(rg, 'bin/darwin-arm64/rg'), to: 'bin/rg' },
    { from: path.join(rg, 'LICENSE'), to: 'bin/rg.LICENSE' }
  ],
  mac: {
    target: [{ target: 'dir', arch: ['arm64'] }],
    icon: need('MURCOTT_PACK_ICON'),
    category: 'public.app-category.developer-tools',
    identity: null, // signed by pack-app.sh
    // The region: without it a Mac in any language but Chinese is told in Chinese.
    extendInfo: { CFBundleDevelopmentRegion: 'en', ...FOLDER_REASONS }
  }
}
