import { useEffect, useState } from 'react'
import { FolderOpen, FolderPlus } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription
} from '@/components/ui/dialog'
import { callBotRpc } from '@/lib/bot-hosts'
import { botFailureMessage } from './bot-presentation'
import { THIS_COMPUTER_HOST_ID } from '@/lib/files/os-open/this-computer-host'

type Choice = { key: string; name: string; path: string }
type Access = {
  members: string[]
  revision: number
  editable: boolean
  choices: Choice[]
  linked: (Choice & { rulings: boolean; available: boolean }) | null
}
const host = { hostId: THIS_COMPUTER_HOST_ID }
const get = (groupId: string, choices = false) =>
  callBotRpc<Access>(host, 'bots.groups.project', { groupId, choices })

export function RoomProject({ groupId, revision }: { groupId: string; revision: number }) {
  const t = useTranslate()
  const [state, setState] = useState<Access | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, choose] = useState('')
  const [rulings, include] = useState(false)
  const linked = state?.linked
  const option = state?.choices.find((c) => c.key === key)
  const warning = linked && !linked.available
  const dismiss = () => {
    setOpen(false)
    choose('')
    include(false)
  }
  useEffect(() => {
    let alive = true
    void get(groupId)
      .then((next) => {
        if (alive) {
          setState(next)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [groupId, revision])
  if (!state || (!linked && !state.editable)) {
    return null
  }
  async function update(next?: string | null) {
    if (busy) {
      return
    }
    setBusy(true)
    try {
      const result =
        next === undefined
          ? await get(groupId, true)
          : await callBotRpc<Access>(host, 'bots.groups.setProject', {
              groupId,
              revision,
              key: next,
              rulings: !!next && rulings
            })
      if (next === undefined && result.revision !== revision) {
        throw new Error('stale room')
      }
      setState(result)
      if (next === undefined) {
        setOpen(true)
        choose(result.linked?.available ? result.linked.key : '')
        include(!!result.linked?.available && result.linked.rulings)
      } else {
        dismiss()
      }
    } catch (error) {
      dismiss()
      toast.error(
        botFailureMessage(error) ??
          t(
            'roomProject.error',
            'Could not update project access. Reopen the room and check the folder and members.'
          )
      )
    } finally {
      setBusy(false)
    }
  }
  const button = 'shrink-0 rounded-md px-2 py-1.5 hover:bg-muted disabled:opacity-60'
  return (
    <div className="shrink-0 border-b border-border/60 px-3 py-1 text-xs" data-room-project="">
      <button
        type="button"
        className={cn(
          button,
          'flex max-w-full items-center gap-1.5',
          warning ? 'text-destructive' : 'text-muted-foreground'
        )}
        disabled={busy}
        aria-expanded={open}
        title={linked?.path}
        onClick={() => (open ? dismiss() : void update())}
      >
        {linked ? (
          <FolderOpen className="size-3.5 shrink-0" aria-hidden />
        ) : (
          <FolderPlus className="size-3.5 shrink-0" aria-hidden />
        )}
        {linked ? (
          <>
            <span className="truncate font-medium">{linked.name}</span>
            <span className="shrink-0">
              {linked.rulings
                ? t('roomProject.withNotes', 'Folder and rulings')
                : t('roomProject.files', 'Folder only')}
            </span>
          </>
        ) : (
          t('roomProject.button', 'Share project')
        )}
      </button>
      {warning && (
        <div role="alert" className="px-2 text-destructive">
          {t(
            'roomProject.changed',
            'The shared folder changed or is unavailable. Sending is paused.'
          )}
        </div>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) {
            dismiss()
          }
        }}
      >
        <DialogContent
          surface="security"
          scrollable
          busy={busy}
          className="sm:max-w-lg text-sm leading-relaxed"
          data-room-access=""
        >
          <DialogHeader>
            <DialogTitle>{t('roomProject.title', 'Project access')}</DialogTitle>
            <DialogDescription className="break-words">
              {state.members.join(' · ')}
            </DialogDescription>
          </DialogHeader>
          {!state.editable ? (
            <>
              <p className="break-all font-mono">{linked?.path}</p>
              <p>
                {t(
                  'roomProject.fixed',
                  'To switch projects or add members, start another group. Before removing a member or the group, close the affected terminals in all discussions.'
                )}
              </p>
            </>
          ) : (
            <>
              {state.choices.length ? (
                <>
                  <label className="block">
                    {t('roomProject.folder', 'Folder on this Mac')}
                    <select
                      value={key}
                      onChange={(e) => {
                        choose(e.target.value)
                        include(false)
                      }}
                      disabled={busy}
                      className="mt-1 block w-full min-w-0 rounded-md border bg-background p-1.5"
                    >
                      <option value="">{t('roomProject.pick', 'Choose a folder…')}</option>
                      {state.choices.map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.name} · {c.path}
                        </option>
                      ))}
                    </select>
                  </label>
                  {option && (
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {option.path}
                    </p>
                  )}
                  <p>
                    {t(
                      'roomProject.info',
                      'These members can read and edit files under their own Claude Code permissions. Confirm in each terminal if asked. The project and sharing options lock after the first message or thread.'
                    )}
                  </p>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={rulings}
                      disabled={busy}
                      onChange={(e) => include(e.target.checked)}
                    />
                    {t('roomProject.rulings', 'Include current task rulings with every message')}
                  </label>
                  {rulings && (
                    <p className="text-muted-foreground">
                      {t(
                        'roomProject.detail',
                        'Includes task titles, rules and decisions from this project’s local ledger. Members may send them to their model provider.'
                      )}
                    </p>
                  )}
                </>
              ) : (
                <p>{t('roomProject.empty', 'Open a project on this Mac first.')}</p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {state.choices.length > 0 && (
                  <button
                    className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-50"
                    type="button"
                    disabled={!option || busy}
                    onClick={() => void update(key)}
                  >
                    {t('roomProject.share', 'Share with members')}
                  </button>
                )}
                {linked && (
                  <button
                    type="button"
                    disabled={busy}
                    className={button}
                    onClick={() => void update(null)}
                  >
                    {t('roomProject.stop', 'Remove access')}
                  </button>
                )}
                <button type="button" className={button} disabled={busy} onClick={dismiss}>
                  {t('roomProject.cancel', 'Cancel')}
                </button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
