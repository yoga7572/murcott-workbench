import { useMemo, useSyncExternalStore } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ActivityBarItem } from './activity-bar-buttons'

const storageKey = 'murcott.projectPanels.v1'
const changed = 'murcott:project-panels-changed'
type Choice = 'inherit' | 'show' | 'hide'
type Rules = Record<string, 'show' | 'hide'>

function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(changed, onChange)
    window.removeEventListener('storage', onChange)
  }
}

function snapshot() {
  try {
    return window.localStorage.getItem(storageKey)
  } catch {
    return null
  }
}

function parse(raw: string | null): Rules {
  try {
    const data = JSON.parse(raw ?? '{}')
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      return Object.fromEntries(
        Object.entries(data).filter(([, v]) => v === 'show' || v === 'hide')
      ) as Rules
    }
  } catch {
    // An unreadable preference must never hide a project.
  }
  return {}
}

const globalKey = (id: string) => `default/${id}`
const projectKey = (project: string, id: string) => `project/${encodeURIComponent(project)}/${id}`
const adjustable = (item: ActivityBarItem) =>
  ['vault', 'source-control', 'workspaces'].includes(item.id)

export type PanelOwner = { id: string; displayName: string }

export function useProjectPanels(items: ActivityBarItem[], owner?: PanelOwner) {
  const t = useTranslate()
  const raw = useSyncExternalStore(subscribe, snapshot, () => null)
  const rules = useMemo(() => parse(raw), [raw])
  const project = owner?.id
  const panels = useMemo(() => {
    if (!project || !items.some((item) => item.id === 'explorer')) {
      return items
    }
    return items.filter(
      (item) =>
        !adjustable(item) ||
        (rules[projectKey(project, item.id)] ?? rules[globalKey(item.id)]) !== 'hide'
    )
  }, [items, project, rules])
  const controls = items.filter(adjustable)
  if (!project || !owner || !controls.length || !items.some((item) => item.id === 'explorer')) {
    return { panels, menu: null }
  }

  const update = (key: string, choice: Choice) => {
    const next = parse(snapshot())
    if (choice === 'inherit') {
      delete next[key]
    } else {
      next[key] = choice
    }
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next))
      window.dispatchEvent(new Event(changed))
    } catch {
      toast.error(t('settings.hostCopy.notKept', 'Your settings could not be saved'))
    }
  }
  const title = t('projectPanels.title', 'Customize panels')
  const options = [
    ['inherit', t('projectPanels.inherit', 'Default')],
    ['show', t('projectPanels.show', 'Show')],
    ['hide', t('projectPanels.hide', 'Hide')]
  ] as const
  const menu = (
    <Popover key={project}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={title}
              className="sidebar-toggle"
              data-panel-settings=""
            >
              <SlidersHorizontal className="size-4" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{title}</TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={title}
        align="end"
        tone="panel"
        className="w-80 text-sm"
        sideOffset={6}
      >
        <div className="space-y-3 p-3">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{owner.displayName}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t('projectPanels.scope', 'This project')}
            </span>
          </div>
          {controls.map(({ id, title: label, icon: Icon }) => {
            const key = projectKey(project, id)
            const current = rules[key] ?? 'inherit'
            return (
              <div key={id} className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate" title={label}>
                    {label}
                  </span>
                </span>
                <div
                  className="flex shrink-0 rounded-md bg-muted p-0.5"
                  role="group"
                  aria-label={label}
                  data-panel={id}
                >
                  {options.map(([value, text]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={current === value}
                      className={cn(
                        'rounded-sm px-2 py-1 text-xs transition-colors motion-reduce:transition-none',
                        current === value
                          ? 'bg-background font-medium shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                      onClick={() => update(key, value)}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
        <div className="space-y-2 border-t border-border p-3">
          <div className="text-xs font-medium text-muted-foreground">
            {t('projectPanels.defaults', 'Defaults for all projects')}
          </div>
          {controls.map(({ id, title: label }) => (
            <label key={id} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate">{label}</span>
              <Switch
                aria-label={label}
                size="compact"
                checked={rules[globalKey(id)] !== 'hide'}
                onCheckedChange={(value) => update(globalKey(id), value ? 'show' : 'hide')}
              />
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
  return { panels, menu }
}
