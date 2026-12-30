import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, Github, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { windowBridge, type LocalGuideBridge } from '@/web/window-bridge'
import { IntegrationStatusPill } from '@/components/integrations/presentation/integration-status-pill'

type Status = Awaited<ReturnType<LocalGuideBridge['github']>>

export function WindowGitHub({ guide }: { guide: LocalGuideBridge }): React.JSX.Element {
  const t = useTranslate()
  const [state, setState] = useState<Status | 'checking'>('checking')
  const [failure, setFailure] = useState(false)
  const [copied, setCopied] = useState(false)
  const check = useCallback(
    async (signIn: boolean) => {
      setState('checking')
      setFailure(false)
      try {
        setState(await guide.github(signIn))
      } catch {
        setState('unknown')
      }
    },
    [guide]
  )
  useEffect(() => {
    void check(false)
  }, [check])
  const labels = {
    checking: t('windowGuide.checking', 'Checking…'),
    installed: t('windowGuide.installed', 'CLI installed'),
    missing: t('windowGuide.missing', 'CLI not found'),
    connected: t('windowGuide.connected', 'Signed in to github.com'),
    unconfirmed: t(
      'windowGuide.unconfirmed',
      'Sign-in could not be verified. Check your connection or sign in again.'
    ),
    unknown: t('windowGuide.unknown', 'Status unavailable.')
  }
  return (
    <div className="space-y-4 rounded-xl border bg-muted/20 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Github className="size-5" />
        <h2 className="font-semibold">GitHub</h2>
        <IntegrationStatusPill
          tone={
            state === 'connected'
              ? 'connected'
              : state === 'missing' || state === 'unconfirmed'
                ? 'attention'
                : 'neutral'
          }
        >
          {labels[state]}
        </IntegrationStatusPill>
        <div className="ml-auto flex flex-wrap gap-2">
          {state === 'missing' && (
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const result = await windowBridge()?.openExternal('https://cli.github.com/')
                if (!result?.ok) {
                  setFailure(true)
                }
              }}
            >
              <ExternalLink />
              {t('windowGuide.install', 'Install gh')}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={state === 'checking'}
            onClick={() => void check(state !== 'missing' && state !== 'unknown')}
          >
            <RotateCw />
            {state === 'missing' || state === 'unknown'
              ? t('windowGuide.recheck', 'Check again')
              : t('windowGuide.checkLogin', 'Check sign-in')}
          </Button>
        </div>
      </div>
      {state !== 'connected' && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {t(
              'windowGuide.githubSignIn',
              'Run this command in your terminal and follow the GitHub prompts. Then check sign-in here.'
            )}
          </p>
          <div className="flex items-center justify-between gap-3 rounded-md border bg-background px-3 py-2">
            <code className="font-mono text-sm">gh auth login</code>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText('gh auth login')
                  setCopied(true)
                  setFailure(false)
                } catch {
                  setFailure(true)
                }
              }}
            >
              {copied ? (
                <>
                  <Check />
                  {t('windowGuide.copied', 'Copied')}
                </>
              ) : (
                <>
                  <Copy />
                  {t('windowGuide.copy', 'Copy command')}
                </>
              )}
            </Button>
          </div>
        </div>
      )}
      {failure && (
        <p role="alert" className="text-sm text-destructive">
          {t(
            'windowGuide.checkFailed',
            'Unable to complete this action. Bring Murcott to the front and try again.'
          )}
        </p>
      )}
    </div>
  )
}
