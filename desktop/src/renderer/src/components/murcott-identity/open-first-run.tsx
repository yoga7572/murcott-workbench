import { createRoot } from 'react-dom/client'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { windowBridge } from '@/web/window-bridge'
import { FirstRun } from './FirstRun'
import { stageWindow } from './opening-stage'

let active: { finished?: () => void } | null = null

/** A replay never completes the real introduction. Keep the same card if the host closes the overlay. */
export function openFirstRun(finished?: () => void): void {
  if (active) {
    active.finished ??= finished
    return
  }
  const run = { finished }
  active = run
  let step = 0
  let stage: Window | null = null
  let watch = 0
  let dispose = (): void => {}
  function release(): void {
    window.clearInterval(watch)
    dispose()
    if (stage && !stage.closed) {
      stage.close()
    }
    stage = null
    void windowBridge()
      ?.firstRun?.cardShown()
      .catch(() => {})
  }
  function finish(): void {
    if (active !== run) {
      return
    }
    active = null
    release()
    run.finished?.()
  }
  function resume(): void {
    if (active !== run || !stage) {
      return
    }
    release()
    render(document, true)
  }
  function render(doc: Document, resumed = false): void {
    const container = doc.createElement('div')
    doc.body.append(container)
    const root = createRoot(container, {
      onUncaughtError: () => queueMicrotask(stage ? resume : finish)
    })
    dispose = () => {
      root.unmount()
      container.remove()
    }
    root.render(
      <TranslationScopeProvider>
        <FirstRun
          onClose={finish}
          resumed={resumed}
          initialStep={step}
          onStep={(index) => {
            step = index
          }}
          onNeedOwner={resume}
        />
      </TranslationScopeProvider>
    )
  }
  try {
    stage = stageWindow()
    if (stage) {
      watch = window.setInterval(() => {
        if (stage?.closed) {
          resume()
        }
      }, 200)
    }
    render(stage?.document ?? document)
  } catch {
    if (stage) {
      resume()
    } else {
      finish()
    }
  }
}
