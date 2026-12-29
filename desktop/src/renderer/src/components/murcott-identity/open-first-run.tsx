import { createRoot } from 'react-dom/client'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { FirstRun } from './FirstRun'

let close: (() => void) | null = null

/** A root of its own, so the app's shell needs no slot for the opening page. */
export function openFirstRun(): void {
  if (close) {
    return
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  close = () => {
    close = null
    root.unmount()
    container.remove()
  }
  root.render(
    <TranslationScopeProvider>
      <FirstRun onClose={() => close?.()} />
    </TranslationScopeProvider>
  )
}
