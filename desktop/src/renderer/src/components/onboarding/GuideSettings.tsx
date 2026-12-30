import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { windowBridge } from '@/web/window-bridge'
import { showOnboardingFromRenderer } from './show-onboarding-event'
import { WindowPermissions } from './WindowPermissions'

export function GuideSettings(): React.JSX.Element | null {
  const t = useTranslate()
  const [resume, setResume] = useState(false)
  const [permissions, setPermissions] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const guide = windowBridge()?.guide
  useEffect(() => {
    if (!guide) {
      return
    }
    function refresh() {
      void window.api.onboarding
        .get()
        .then((state) => {
          setResume(Boolean(state.windowPage && state.outcome === 'dismissed'))
        })
        .catch(() => setError(true))
    }
    refresh()
    window.addEventListener('murcott:guide-closed', refresh)
    return () => window.removeEventListener('murcott:guide-closed', refresh)
  }, [guide])
  async function replay(mode: 'restart' | 'resume' | 'opening') {
    setBusy(true)
    setError(false)
    try {
      if (mode === 'opening') {
        const { openFirstRun } = await import('@/components/murcott-identity/open-first-run')
        openFirstRun()
      } else {
        await showOnboardingFromRenderer(mode)
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  if (!guide) {
    return null
  }
  return (
    <SettingsGroup title={t('windowGuide.guide', 'Getting started')}>
      <div data-settings-row="" className="flex flex-wrap items-center gap-2 py-3">
        <span className="mr-auto text-sm">{t('windowGuide.welcome', 'Welcome to Murcott')}</span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void replay('opening')}>
          {t('windowGuide.opening', 'Replay opening')}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void replay('restart')}>
          {t('windowGuide.restart', 'Restart guide')}
        </Button>
        {resume && (
          <Button size="sm" disabled={busy} onClick={() => void replay('resume')}>
            {t('windowGuide.resume', 'Resume guide')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t('windowGuide.saveFailed', 'Could not save progress. Try again.')}
        </p>
      )}
      <div data-settings-row="" className="flex items-center justify-between gap-3 py-3">
        <span className="text-sm">{t('windowGuide.permissions', 'System permissions')}</span>
        <Button variant="outline" size="sm" onClick={() => setPermissions(true)}>
          {t('windowGuide.manage', 'Manage permissions')}
        </Button>
      </div>
      <Dialog open={permissions} onOpenChange={setPermissions}>
        <DialogContent
          surface="security"
          scrollable
          aria-describedby={undefined}
          className="max-h-[85vh] sm:max-w-lg"
        >
          <DialogTitle className="sr-only">
            {t('windowGuide.permissions', 'System permissions')}
          </DialogTitle>
          <WindowPermissions />
        </DialogContent>
      </Dialog>
    </SettingsGroup>
  )
}
