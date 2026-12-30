// Alma's centered start page, using the same catalog, draft and dialogs as the sidebar.
import { useState } from 'react'
import { ArrowRight, MessageCircle, Plus, Users } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-home-open'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { BotAvatar } from '../bots/BotAvatar'
import { LazyBotGroupMembersDialog, LazyBotCreationDialog } from '../bots/lazy-bot-dialogs'

// Kept in this window only while the person switches modes. Never send on opening a chat.
let unsent = ''
export default function ChatStart(): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const [selected, pick] = useState<string>()
  const bot = bots.find((b) => botRefKey(b) === selected) ?? bots[0]
  const [draft, setDraft] = useState(unsent)
  const [dialog, show] = useState<'new' | 'import' | 'group' | null>(null)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const close = () => show(null)
  async function start(): Promise<void> {
    if (!bot || pending) {
      return
    }
    setPending(true)
    setFailed(false)
    try {
      if (await openBotHomeTab(bot, { draft })) {
        if (unsent === draft) {
          unsent = ''
        }
        setDraft('')
      } else {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="flex flex-1 min-w-0 flex-col overflow-auto bg-background p-8" data-desk-chat="">
      <div className="mx-auto my-auto flex w-full max-w-lg flex-col items-center gap-3 py-8">
        {bot ? (
          <BotAvatar bot={bot} size="large" className="size-16 rounded-2xl text-2xl shadow-sm" />
        ) : (
          <MessageCircle className="size-10 text-muted-foreground" />
        )}
        <h1 className="text-center text-3xl font-semibold">
          {t('desk.today', 'What’s on your mind?')}
        </h1>
        <p className="mb-3 text-center text-sm text-muted-foreground">
          {bot
            ? t(
                'desk.hint',
                'Bring an idea or a draft into a private chat. You can edit it before sending.'
              )
            : t('desk.first', 'Write your draft first. Add a member when you are ready.')}
        </p>
        <div className="w-full rounded-2xl border bg-background px-3 py-2 shadow-sm focus-within:border-foreground/40">
          <Textarea
            variant="composite"
            value={draft}
            disabled={pending}
            placeholder={t('desk.idea', 'Write a message…')}
            rows={3}
            onChange={(e) => {
              unsent = e.target.value
              setDraft(unsent)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void start()
              }
            }}
          />
          <div className="flex items-center gap-2">
            {bot ? (
              <select
                aria-label={t('desk.recipient', 'Chat with')}
                disabled={pending}
                className="min-w-0 max-w-[60%] truncate bg-transparent text-sm"
                value={botRefKey(bot)}
                onChange={(e) => pick(e.target.value)}
              >
                {bots.map((b) => (
                  <option key={botRefKey(b)} value={botRefKey(b)}>
                    {b.name} · {b.agent}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-sm text-muted-foreground">
                {t('desk.noAgent', 'Unassigned')}
              </span>
            )}
            <Button
              className="ml-auto rounded-full gap-1"
              size="sm"
              disabled={!bot || pending}
              onClick={() => void start()}
            >
              {t('desk.open', 'Open chat')}
              <ArrowRight className="size-4" />
            </Button>
          </div>
        </div>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t('desk.failed', 'Could not open this chat. Your draft is still here.')}
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" variant={bot ? 'ghost' : 'default'} onClick={() => show('new')}>
            <Plus className="size-4" />
            {t('desk.newBot', 'Add member')}
          </Button>
          {bots.length > 1 && (
            <Button size="sm" variant="ghost" onClick={() => show('group')}>
              <Users className="size-4" />
              {t('desk.group', 'New group chat')}
            </Button>
          )}
        </div>
        {dialog === 'group' ? (
          <LazyBotGroupMembersDialog onClose={close} />
        ) : dialog ? (
          <LazyBotCreationDialog
            mode={dialog}
            onClose={close}
            onCreated={close}
            onImport={() => show('import')}
          />
        ) : null}
      </div>
    </div>
  )
}
