import { windowBridge } from '@/web/window-bridge'

let started = false

/** The hidden window may never get a frame. Watch the app's real content instead. */
export function startFirstRun(): void {
  const firstRun = windowBridge()?.firstRun
  const root = document.getElementById('root')
  if (!firstRun?.due || !root || started) {
    return
  }
  started = true
  const finished = (): void => {
    window.dispatchEvent(new Event('murcott:first-run-finished'))
  }
  const open = async (): Promise<void> => {
    try {
      if (!(await firstRun.claim())) {
        return finished()
      }
      const { openFirstRun } = await import('./open-first-run')
      openFirstRun(finished)
    } catch {
      void firstRun.cardShown()?.catch(() => {})
      finished()
    }
  }
  const ready = (): void => {
    if (root.childElementCount === 0 || root.querySelector('[data-local-waking]')) {
      return
    }
    observer.disconnect()
    void open()
  }
  const observer = new MutationObserver(ready)
  observer.observe(root, { childList: true, subtree: true, attributes: true })
  ready()
}
