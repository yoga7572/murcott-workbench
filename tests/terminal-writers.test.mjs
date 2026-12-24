import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'

// The person's CLI hears the person and nobody else: no button may type words into it that the person
// did not write. Every place that can put bytes into a terminal is named here, with who sets it off.
// A new place, or one more call in a known one, fails until it has been read and named.
const root = fileURLToPath(new URL('..', import.meta.url))
const PAGE = 'desktop/src/renderer/src/'

function sources(dir, ext) {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && ext.test(f.name) && !/\.(spec|test|fixture|test-fixture)\.|\.generated\.|-test-harness\./.test(f.name))
    .map(f => relative(root, join(f.parentPath, f.name))).filter(f => !f.includes('node_modules')).sort()
}
// { file: how many times it calls one of `names` }, without the lines that import or declare them.
function calls(files, pattern) {
  const found = {}
  for (const file of files) {
    const n = readFileSync(join(root, file), 'utf8').split('\n')
      .filter(l => !/^\s*(\/\/|\*|\/\*|import\b)|\bfunction \w+\(/.test(l)).join('\n').match(pattern)?.length ?? 0
    if (n) found[file] = n
  }
  return found
}
const under = (dir, map) => Object.fromEntries(Object.entries(map).map(([f, n]) => [dir + f, n]))
const page = sources(PAGE, /\.tsx?$/), shared = sources('desktop/src/shared/', /\.tsx?$/), host = sources('core/', /\.mjs$/)

test('host: a terminal is typed into only for sent words, the stop key and the screen itself', () => {
  assert.deepEqual(calls(host, /\bterminal\.(?:send|interrupt)\(|\bfleet\.send\(/g), {
    'core/dispatch/dispatch.mjs': 2, // the earlier app (core/app.mjs), not started by the window
    // The outbox: what the person sent, sent again or left waiting and then pressed Resume for, and /clear,
    // each in the person's own words; and the Stop key.
    'core/seat/driver.mjs': 2,
    'core/ui/surface.mjs': 1 // the earlier app
  })
  assert.deepEqual(calls(host, /\bio\.write(?:Automatic)?\(/g), {
    'core/pane/rpc.mjs': 1, // terminal.send, for the page's callers below
    'core/pane/streams.mjs': 3 // keys typed into a terminal on the screen, and the screen's own replies
  })
})
test('host: only a sent message goes into the outbox', () => {
  assert.deepEqual(calls(host, /\b(?:driver|seats|store)\.enqueue\(/g), {
    'core/rooms/delivery.mjs': 1, 'core/rooms/seats.mjs': 1, // a message to a group, to each member it is for
    'core/seat/driver.mjs': 1, 'core/seat/rpc.mjs': 1,
    'core/session/write.mjs': 1 // the chat's box: Send, or "Send again" on a message in doubt
  })
})
test('page: bytes for a terminal leave only from these places', () => {
  const chat = 'components/native-chat/', messaging = 'lib/agent-session/messaging/'
  assert.deepEqual(calls(page, /\bsendRuntimePtyInput(?:Verified|BatchVerified)?\(|'terminal\.send'/g), under(PAGE, {
    [chat + 'composer/submit/use-native-chat-composer-interrupt.ts']: 1, // Esc
    [chat + 'session/terminal/send/native-chat-input-clear.ts']: 2, // empties the line a message is about to use
    [chat + 'session/terminal/send/native-chat-observed-send.ts']: 1,
    [chat + 'session/terminal/send/native-chat-runtime-image-send.ts']: 3,
    [chat + 'session/terminal/send/native-chat-runtime-send.ts']: 4,
    [chat + 'session/terminal/send/use-native-chat-interactive-send.ts']: 2, // an answer pressed on a card; Esc
    'components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-transport.ts': 2, // the keyboard
    [messaging + 'paste/agent-draft-paste-content.ts']: 2, // the prompt written for a new agent
    [messaging + 'paste/agent-paste-draft.ts']: 1,
    [messaging + 'terminal/active-agent-note-send-delivery.ts']: 3, // the person's own notes
    'runtime/hosted-terminals/input/runtime-terminal-input-send.ts': 1,
    'runtime/hosted-terminals/input/runtime-terminal-verified-input.ts': 2
  }))
})
test('page: the chat of a terminal tab types only what its box sent or a card was answered with', () => {
  const chat = PAGE + 'components/native-chat/'
  assert.deepEqual(calls(page, /\b(?:sendNativeChatMessage(?:WithImageAttachments)?|(?:type|send)NativeChat(?:Typed)?Command|sendNativeChatAskAnswer|submitNativeChatPrompt)\(/g), under(chat, {
    'composer/pickers/use-native-chat-picker-command-dispatch.ts': 2, // Enter on a command in the box's own list
    'composer/submit/use-native-chat-pty-composer-send.ts': 5, // Send
    'session/terminal/send/native-chat-runtime-image-send.ts': 1,
    'session/terminal/send/use-native-chat-interactive-send.ts': 3
  }))
})
test('page: a quick command is one the person saved, and there are none to begin with', () => {
  assert.deepEqual(Object.keys(calls(page, /\bsendTerminalQuickCommandToPane\(/g)), [PAGE + 'components/terminal-pane/quick-commands/create-terminal-pane-menu-quick-command.ts'])
  assert.match(readFileSync(join(root, 'desktop/src/shared/terminal/quick-commands/terminal-quick-commands.ts'), 'utf8'), /DEFAULT_TERMINAL_QUICK_COMMANDS: TerminalQuickCommand\[\] = \[\]\n/)
})
test('page: no control turns a pick into a command, and none sends words of its own', () => {
  assert.deepEqual({
    ...calls([...page, ...shared], /\bbuildNativeChatSessionOptionCommand\b|\bdispatchCommand\(\s*(?:midSession|apply\.midSession)\b|\.dispatchCommand\(command\b/g),
    ...calls(page, /\bNATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE\b/g)
  }, {})
})
test('page: the keyboard of a terminal is only used by terminals', () => {
  const others = Object.keys(calls(page, /\.sendInput(?:Immediate|Accepted)?\(/g)).map(f => f.slice(PAGE.length))
    .filter(f => !f.startsWith('components/terminal-pane/') && !f.startsWith('runtime/hosted-terminals/streams/'))
  assert.deepEqual(others, ['components/dashboard/terminal-preview/AgentTerminalPreview.tsx',
    'components/dashboard/terminal-preview/links/dashboard-preview-link-interaction.ts',
    'components/dashboard/terminal-preview/transport/remote-runtime-terminal-preview-api.ts',
    'components/standalone-terminal/input/preview-terminal-key-handler.ts', 'components/standalone-terminal/open-standalone-terminal.ts'])
})
