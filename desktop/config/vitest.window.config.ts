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
      'src/renderer/src/web/preload-api/preferences/host-copy.spec.ts',
      'src/renderer/src/web/preload-api/workspaces/web-workspace-session-host-tabs.spec.ts',
      'src/renderer/src/web/preload-api/app/web-notifications-api.spec.ts',
      'src/renderer/src/web/window-awake.spec.ts',
      'src/renderer/src/lib/files/os-open/this-computer-host.spec.ts',
      'src/renderer/src/components/unbuilt-entries.spec.tsx',
      'src/renderer/src/components/status-bar/DemoDataStatusSegment.spec.tsx',
      'src/renderer/src/components/native-chat/prompts/NativeChatResolutionReceipt.terminal.spec.tsx',
      'src/renderer/src/components/native-chat/links/actions/native-chat-file-git-diff.spec.ts',
      'src/renderer/src/components/native-chat/tools/diffs/native-chat-changed-files.spec.tsx',
      'src/renderer/src/components/native-chat/messages/notices/NativeChatSeatStopRow.spec.tsx',
      'src/renderer/src/components/native-chat/usage/NativeChatInterruptedContinue.take-again.spec.tsx',
      'src/shared/bots/bot-usage-limit-stop.held.spec.ts',
      'src/main/bots/bot-item-usage-limit-wait.no-time.spec.ts',
      'src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.preview.spec.tsx',
      'src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.spec.tsx',
      'src/shared/agent-status/presentation/agent-tool-preview.spec.ts',
      'src/renderer/src/components/bots/use-bot-now.terminal.spec.ts',
      'src/renderer/src/components/bots/seat-stops.terminal.spec.tsx',
      'src/shared/bots/bot-row-status.spec.ts',
      'src/shared/bots/bot-others-work.spec.ts',
      'src/renderer/src/components/terminal-pane/controller/TerminalPaneLazyOverlays.ended.spec.tsx',
      'src/renderer/src/components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-transport-terminal-ended.spec.ts',
      'src/renderer/src/components/native-chat/session/options/controls/NativeChatRunningOptionsLabel.spec.tsx',
      'src/renderer/src/components/native-chat/session/options/controls/NativeChatPermissionModePicker.after-turn.spec.tsx',
      'src/renderer/src/components/native-chat/composer/submit/native-chat-reply-send.spec.tsx',
      'src/renderer/src/components/native-chat/conversation/slots/native-chat-usage-limit-notice-row.spec.tsx',
      'src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor.spec.ts',
      'src/shared/agent-session/view/structured-agent-session-composer.spec.ts',
      'src/shared/native-chat/input/session-options/native-chat-session-option-values-without-model.spec.ts',
      'src/shared/native-chat/input/session-options/native-chat-status-session-options.spec.ts',
      'src/renderer/src/components/native-chat/queue/typed-at-rest-queue.spec.tsx',
      'src/renderer/src/components/native-chat/session/structured/typed-at-rest-host.spec.tsx'
    ],
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
})
