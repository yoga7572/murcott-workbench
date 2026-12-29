import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'

const FOLD_LINES = 6
const FOLD_LENGTH = 500

/** Someone's words as they were written; a long text starts folded. */
export function TaskText({
  text,
  literal = false,
  muted = false
}: {
  text: string
  /** Program output rather than prose. */
  literal?: boolean
  muted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const shown = stripAnsiEscapeSequences(text).trim()
  const long = shown.length > FOLD_LENGTH || shown.split('\n').length > FOLD_LINES
  return (
    <div className="min-w-0">
      <p
        dir="auto"
        className={cn(
          'whitespace-pre-wrap wrap-anywhere',
          literal ? 'font-mono text-xs' : 'text-sm',
          muted && 'text-muted-foreground',
          long && !open && 'line-clamp-6'
        )}
      >
        {shown}
      </p>
      {long ? (
        <Button
          variant="link-muted"
          size="inlineText"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open
            ? t('components.murcottTasks.text.less', 'Show less')
            : t('components.murcottTasks.text.more', 'Show all')}
        </Button>
      ) : null}
    </div>
  )
}
