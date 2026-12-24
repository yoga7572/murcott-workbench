import React, { useState, useSyncExternalStore } from 'react'
import { FlaskConical } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  LOCAL_RESPONSE_SOURCES,
  hasStandInLocalResponses,
  localResponseSources,
  subscribeLocalResponseSources,
  type LocalResponseSource
} from '@/web/runtime/client/local-response-sources'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'

function sourceLabel(source: LocalResponseSource, t: Translate): string {
  switch (source) {
    case 'demo':
      return t('statusBar.demoData.demo', 'Demo')
    case 'tape':
      return t('statusBar.demoData.tape', 'Tape')
    case 'default':
      return t('statusBar.demoData.default', 'Default')
    case 'real':
      return t('statusBar.demoData.real', 'Real')
  }
}

function SourceList(): React.JSX.Element {
  const t = useTranslate()
  const methods = useSyncExternalStore(subscribeLocalResponseSources, localResponseSources)
  return (
    <div
      data-local-response-source-list=""
      className="max-h-[28rem] overflow-y-auto scrollbar-sleek"
    >
      {LOCAL_RESPONSE_SOURCES.map((source) => {
        const rows = methods
          .flatMap(({ method, counts }) => {
            const count = counts[source]
            return count ? [{ method, count }] : []
          })
          .sort((a, b) => a.method.localeCompare(b.method))
        if (rows.length === 0) {
          return null
        }
        return (
          <section key={source} aria-label={sourceLabel(source, t)}>
            <div className="sticky top-0 flex items-center justify-between gap-2 border-b border-border/40 bg-popover px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
              <span>{sourceLabel(source, t)}</span>
              <span className="tabular-nums">{rows.length}</span>
            </div>
            <ul className="px-3 py-1">
              {rows.map(({ method, count }) => (
                <li key={method} className="flex items-center justify-between gap-3 py-0.5 text-xs">
                  <span className="min-w-0 truncate font-mono text-[11px]">{method}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {count}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/**
 * Says that some of what is on screen is not real, and lists which methods answered with what.
 * Only the local host's connection records sources, so every other entry renders nothing here.
 */
export function DemoDataStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const visible = useSyncExternalStore(subscribeLocalResponseSources, hasStandInLocalResponses)
  if (!visible) {
    return null
  }
  const label = t('statusBar.demoData.label', 'Demo data')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-local-response-sources=""
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
        >
          <FlaskConical className="size-3 text-muted-foreground" />
          <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        aria-label={label}
        className="w-[24rem] max-w-[calc(100vw-2rem)]"
      >
        <SourceList />
      </PopoverContent>
    </Popover>
  )
}
