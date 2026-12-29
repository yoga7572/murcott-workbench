import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** Why a write was not done, beside its button. */
export function TaskWriteProblem({
  write
}: {
  write: { problem: string | null; unanswered: boolean; discard: () => void }
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!write.problem) {
    return null
  }
  return (
    <p role="alert" className="min-w-0 text-xs wrap-anywhere text-destructive">
      {write.problem}
      {write.unanswered ? (
        <>
          {' '}
          <Button variant="link-underlined" size="inlineText" onClick={write.discard}>
            {t('components.murcottTasks.write.discard', 'Discard it')}
          </Button>
        </>
      ) : null}
    </p>
  )
}
