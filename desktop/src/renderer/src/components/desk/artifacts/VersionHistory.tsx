// Adapted from krl-gr/upcomputer @ c9b87f679c9eb75456a23079f47e33cafdd9ef6b
// packages/tasks-web/src/artifacts/ui. MIT, see desktop/resources/licenses/upcomputer-MIT.txt.
import { CheckIcon } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { Card } from '../use-board'

export function VersionList(props: {
  versions: NonNullable<Card['results']>
  shown: number
  onShow: (v: number) => void
}) {
  const t = useTranslate()
  return (
    <ol className="flex max-h-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-b p-2">
      {props.versions
        .map(({ savedAt }, i) => {
          const version = i + 1
          const isLatest = version === props.versions.length
          const active = version === props.shown
          return (
            <li
              key={version}
              className={cn(
                'group/version relative rounded-md px-2 py-1.5 hover:bg-accent',
                active && 'bg-accent'
              )}
              data-artifact-version={version}
            >
              <button
                type="button"
                className="block w-full cursor-pointer text-left outline-none before:absolute before:inset-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-ring"
                aria-current={active}
                onClick={() => props.onShow(version)}
              >
                <span className="flex h-5 items-center gap-1.5 text-sm">
                  <span className="font-medium text-foreground tabular-nums">v{version}</span>
                  {isLatest ? (
                    <span className="text-xs text-muted-foreground">
                      {t('desk.latest', 'Latest')}
                    </span>
                  ) : null}
                  {active ? <CheckIcon aria-hidden className="size-3.5 text-foreground" /> : null}

                  <time dateTime={savedAt} className="ms-auto text-xs text-muted-foreground">
                    {new Date(savedAt).toLocaleString()}
                  </time>
                </span>
              </button>
            </li>
          )
        })
        .toReversed()}
    </ol>
  )
}
