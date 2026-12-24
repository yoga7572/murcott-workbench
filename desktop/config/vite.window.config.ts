import { resolve } from 'node:path'
import { mergeConfig } from 'vite'
import webConfig from './vite.web.config.ts'

/** The shell window's page (shell/window): the web build with the entry that skips pairing. */
export default mergeConfig(webConfig, {
  cacheDir: resolve('.cache/vite/window'),
  build: {
    outDir: resolve('out/window'),
    rollupOptions: { input: resolve('src/renderer/local-index.html') }
  }
})
