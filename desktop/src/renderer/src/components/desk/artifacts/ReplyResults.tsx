import { createContext, lazy, Suspense, useContext, useState, type ReactNode } from 'react'
import { PanelRightOpen } from 'lucide-react'
import { windowBridge } from '@/web/window-bridge'
import { useTranslate } from '@/i18n/use-translate'

export const Results = lazy(() => import('./ArtifactsPanel'))
const OpenReply = createContext<((text: string) => void) | null>(null)

export function ReplyResults({ scope, children }: { scope: string; children: ReactNode }) {
  const [selection, set] = useState<{ scope: string; text: string }>()
  if (!windowBridge()?.board) return <>{children}</>
  return (
    <OpenReply.Provider value={(text) => set({ scope, text })}>
      <div className="@container/results relative flex min-h-0 min-w-0 flex-1">
        <div className="relative flex min-h-0 min-w-0 flex-1">{children}</div>
        {selection?.scope === scope && (
          <Suspense fallback={null}>
            <Results key={scope} reply={selection.text} close={() => set(undefined)} />
          </Suspense>
        )}
      </div>
    </OpenReply.Provider>
  )
}
export function ViewReply({ text }: { text: string }) {
  const open = useContext(OpenReply)
  const t = useTranslate()
  if (!open || !text.trim()) return null
  const label = t('desk.side', 'Open reply on the right')
  return (
    <button
      data-open-reply=""
      type="button"
      title={label}
      aria-label={label}
      onClick={() => open(text)}
      className="inline-flex size-6 items-center justify-center rounded-md text-chat-hint hover:bg-muted hover:text-foreground"
    >
      <PanelRightOpen className="size-3.5" />
    </button>
  )
}
