import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-turn-diff-setting-target'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatDiffCard } from './NativeChatDiffCard'
import { warmNativeChatDiffCard } from './native-chat-diff-card-body-preload'
import { NativeChatFileCard } from '../../files/NativeChatFileCard'
import {
  useNativeChatTurnFileDiff,
  type NativeChatTurnFileSource
} from './use-native-chat-turn-file-diff'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import { getRelativePathInsideRoot } from '@/lib/path'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import {
  NativeChatCardHideButton,
  NATIVE_CHAT_HIDEABLE_CARD_CLASS
} from '../../messages/disclosure/NativeChatCardHideButton'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { nativeChatTimelineChevronStateClass } from '../../messages/events/native-chat-timeline-row'
import { nativeChatEditFileBaseName } from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import { NATIVE_CHAT_TURN_DIFF_SHOWN_FILES } from '../../viewport/virtualization/native-chat-row-height-estimate'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

function TurnDiffFilePatches({
  file,
  source
}: {
  file: NativeChatTurnDiffFile
  source: NativeChatTurnFileSource | null
}): React.JSX.Element {
  const t = useTranslate()
  const note =
    source === 'not-a-repository'
      ? t(
          'components.native-chat.turnDiff.notARepository',
          'This folder is not a git repository. These are the edits of this turn.'
        )
      : source === 'repository-elsewhere'
        ? t(
            'components.native-chat.turnDiff.repositoryElsewhere',
            'This folder is part of a git repository kept elsewhere, and Murcott cannot read its changes from here. These are the edits of this turn.'
          )
        : source === 'unchanged'
          ? t(
              'components.native-chat.turnDiff.noGitChange',
              'Git has no uncommitted change of this file. These are the edits of this turn.'
            )
          : source === 'unknown'
            ? t(
                'components.native-chat.turnDiff.gitUnknown',
                'Git could not be asked about this file. These are the edits of this turn.'
              )
            : null
  return (
    <div className="pl-1.5">
      {note ? <p className="py-1">{note}</p> : null}
      {file.edits.map((edit) => {
        const patch = nativeChatTurnDiffEditFile(edit)
        return patch ? (
          <NativeChatDiffCard
            key={`${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}
            file={patch}
            initialOpen
            disclosureKey={`turn-diff-card:${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}
          />
        ) : null
      })}
    </div>
  )
}

function TurnDiffFileRow({ file }: { file: NativeChatTurnDiffFile }): React.JSX.Element {
  const t = useTranslate()
  const name = nativeChatEditFileBaseName(file.path)
  const disclosureKey = `turn-diff:${file.edits[0]?.target.messageId}:${file.path}`
  const { open, setOpen } = useNativeChatDisclosure(disclosureKey, false)
  const { source, onOpen } = useNativeChatTurnFileDiff(file.path, open, setOpen)
  const worktreePath = useNativeChatFileOpen()?.worktreePath ?? null
  // Agents often name files absolutely; the chat's own directory is noise in a narrow row.
  const shownPath = getRelativePathInsideRoot(file.path, worktreePath) ?? file.path
  const showDiff = t('components.native-chat.turnDiff.showDiff', 'Show diff: {{path}}', {
    path: file.path
  })
  return (
    <div>
      <div className="group/timeline-row flex min-w-0 items-center gap-0.5">
        <NativeChatFileCard
          variant="row"
          path={file.path}
          name={name}
          detail={shownPath.slice(0, -name.length)}
          meta={
            <>
              <span>
                {file.deleted
                  ? t('components.native-chat.turnDiff.deleted', 'Deleted')
                  : file.created
                    ? t('components.native-chat.turnDiff.created', 'New')
                    : t('components.native-chat.turnDiff.modified', 'Modified')}
              </span>
              <DiffLineCounts added={file.added} removed={file.removed} />
            </>
          }
          action={{
            label: t('components.native-chat.turnDiff.openDiff', 'Show diff'),
            tooltip: showDiff,
            onOpen
          }}
        />
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0"
          aria-expanded={open}
          aria-label={showDiff}
          onClick={() => setOpen(!open)}
          // Its patches open with the row, before a card of theirs could load the grammar.
          onPointerEnter={() => warmNativeChatDiffCard(file.path)}
          onFocus={() => warmNativeChatDiffCard(file.path)}
        >
          <ChevronRight
            aria-hidden
            className={cn('size-3.5', nativeChatTimelineChevronStateClass(open))}
          />
        </Button>
      </div>
      <NativeChatExpandable open={open}>
        <TurnDiffFilePatches file={file} source={source} />
      </NativeChatExpandable>
    </div>
  )
}

export function NativeChatTurnDiffRollup({
  diff
}: {
  diff: NativeChatTurnDiff
}): React.JSX.Element {
  const t = useTranslate()
  const { open: showAll, setOpen: setShowAll } = useNativeChatDisclosure(
    `turn-diff-files:${diff.files[0]?.edits[0]?.target.messageId}`,
    false
  )
  const { visible: files, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  )
  const hideButton = (
    <NativeChatCardHideButton
      updates={{ nativeChatTurnDiffSummary: false }}
      settingSectionId={NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID}
      hiddenMessage={t(
        'components.native-chat.turnDiff.hidden',
        "Murcott won't show turn diffs anymore"
      )}
    />
  )
  return (
    <div
      className={`${NATIVE_CHAT_HIDEABLE_CARD_CLASS} rounded-lg border border-chat-code-border p-2 text-xs text-chat-foreground-faint`}
    >
      <div className="flex min-w-0 items-center gap-1.5 px-1.5 pb-1">
        <span className="flex min-w-0 items-baseline gap-1.5 overflow-x-clip">
          <span className="min-w-0 truncate">
            {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
              count: diff.files.length,
              defaultValue_one: '{{count}} changed file'
            })}
          </span>
          <DiffLineCounts added={diff.added} removed={diff.removed} />
          {diff.truncated ? (
            <span>{t('components.native-chat.turnDiff.partial', 'Only part is shown')}</span>
          ) : null}
        </span>
        {hideButton}
      </div>
      <div className="space-y-0.5">
        {files.map((file) => (
          <TurnDiffFileRow key={file.path} file={file} />
        ))}
        {remaining > 0 ? (
          <Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
            {t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
              count: remaining
            })}
          </Button>
        ) : null}
      </div>
      {diff.ranCommand ? (
        <p className="px-1.5 pt-1.5">
          {t(
            'components.native-chat.turnDiff.commandFiles',
            'Files changed by a command are not listed here.'
          )}
        </p>
      ) : null}
    </div>
  )
}
