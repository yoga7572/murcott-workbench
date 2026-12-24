import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** The shell window's client specs alone. The full config needs the workspace packages built first. */
export default defineConfig({
  cacheDir: resolve('out/vitest-window'),
  resolve: {
    alias: { '@renderer': resolve('src/renderer/src'), '@': resolve('src/renderer/src') }
  },
  test: {
    include: [
      'src/renderer/src/web/runtime/client/local-*.spec.ts',
      'src/renderer/src/web/preload-api/preferences/web-default-language.spec.ts',
      'src/renderer/src/web/preload-api/app/web-notifications-api.spec.ts',
      'src/renderer/src/web/window-awake.spec.ts',
      'src/renderer/src/lib/files/os-open/this-computer-host.spec.ts',
      'src/renderer/src/components/status-bar/DemoDataStatusSegment.spec.tsx',
      'src/renderer/src/components/native-chat/prompts/NativeChatResolutionReceipt.terminal.spec.tsx',
      'src/shared/agent-status/presentation/agent-tool-preview.spec.ts',
      'src/renderer/src/components/bots/use-bot-now.terminal.spec.ts'
    ],
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
})
