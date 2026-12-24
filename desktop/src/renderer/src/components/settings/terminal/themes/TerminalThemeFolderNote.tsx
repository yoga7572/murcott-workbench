import { useTranslate } from '@/i18n/use-translate'
import {
  TERMINAL_THEME_FILE_NEEDS,
  type TerminalThemeFiles,
  type UnreadableTerminalThemeFile
} from '../../../../../../shared/terminal-themes/terminal-theme-file'

/** Where the person's own theme files go, and which files in there (or beside the app) are not offered. */
export function TerminalThemeFolderNote({
  files
}: {
  files: TerminalThemeFiles
}): React.JSX.Element | null {
  const t = useTranslate()
  const why = ({ missing }: UnreadableTerminalThemeFile): string =>
    !missing
      ? t('components.settings.terminalThemes.fileNotOpened', 'it could not be opened')
      : missing.length >= TERMINAL_THEME_FILE_NEEDS
        ? t('components.settings.terminalThemes.fileWithoutColors', 'it has no theme colors in it')
        : t('components.settings.terminalThemes.fileMissingColors', 'missing {{colors}}', {
            colors: missing.join(', ')
          })
  if (!files.folder && files.unreadable.length === 0) {
    return null
  }
  return (
    <div className="space-y-2 py-2 text-xs text-muted-foreground">
      {files.folder ? (
        <p>
          {t(
            'components.settings.terminalThemes.folder',
            'To add a theme, put its file (the format Ghostty uses) in this folder:'
          )}{' '}
          <code className="select-text break-all font-mono text-foreground">{files.folder}</code>
        </p>
      ) : null}
      {files.unreadable.length > 0 ? (
        <div role="status">
          <p>
            {t(
              'components.settings.terminalThemes.unreadable',
              'These files are not in the list because they cannot be used:'
            )}
          </p>
          <ul className="list-disc pl-5">
            {files.unreadable.map((entry) => (
              <li key={`${entry.place}:${entry.file}`} className="select-text">
                <span className="text-foreground">{entry.file}</span>: {why(entry)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}
