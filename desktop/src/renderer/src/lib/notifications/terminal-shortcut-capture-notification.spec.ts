// @vitest-environment happy-dom
// The note that a key pressed in a terminal went to Murcott: once for each shortcut, in the person's language.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

vi.mock('sonner', () => ({ toast: { message: vi.fn() } }))
const said = vi.mocked(toast.message)

afterEach(() => {
  localStorage.clear()
  said.mockClear()
  vi.unstubAllGlobals()
})

it.each([
  ['zh-Hant', ['已處理終端機快速鍵', '選取工作區 1–9', '開啟快速鍵']],
  ['zh', ['已处理终端快捷键', '选择工作区 1–9', '打开快捷键']]
])('is given once, also over a new start of the window, in %s', async (language, words) => {
  const catalog = readFileSync(resolve(`src/renderer/src/i18n/locales/${language}.json`), 'utf8')
  vi.stubGlobal('fetch', async () => new Response(catalog))
  /** One start of the window: every module new, only what the browser keeps is still there. */
  const start = async (): Promise<() => void> => {
    vi.resetModules()
    const { i18n } = await import('@/i18n/i18n')
    await i18n.changeLanguage(language)
    const notice = await import('./terminal-shortcut-capture-notification')
    return () =>
      notice.showTerminalShortcutCaptureNotification({
        actionId: 'workspace.selectByIndex',
        platform: 'darwin'
      })
  }
  const press = await start()
  press()
  await vi.waitFor(() => expect(said).toHaveBeenCalledTimes(1))
  const [title, more] = said.mock.calls[0]!
  expect([title, more?.description, more?.action]).toEqual([
    words[0],
    expect.stringContaining(words[1]!),
    expect.objectContaining({ label: words[2] })
  ])
  press()
  const pressAfterRestart = await start()
  pressAfterRestart()
  await new Promise((done) => setTimeout(done, 50))
  expect(said).toHaveBeenCalledTimes(1)
})
