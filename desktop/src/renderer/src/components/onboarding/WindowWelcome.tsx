import { useEffect, useRef, useState } from 'react'
import { Headphones, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import logo from '../../../../../resources/logo.svg'
import chime from '../../../../../resources/notification-sounds/sonar.mp3?url'
import { WindowPermissions } from './WindowPermissions'
import { OnboardingLanguageSwitcher } from './OnboardingLanguageSwitcher'
import { OnboardingSkipConfirmationDialog } from './OnboardingSkipConfirmationDialog'
import './window-welcome.css'

export function WindowWelcome({
  onboarding,
  onOnboardingChange
}: {
  onboarding: OnboardingState
  onOnboardingChange: (state: OnboardingState) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [language, setLanguage] = useState(false)
  const [skip, setSkip] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [sound, setSound] = useState(false)
  const [soundError, setSoundError] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const panel = useRef<HTMLElement>(null)
  const permissions = onboarding.windowPage === 'permissions'
  const title = permissions
    ? t('windowGuide.permissions', 'System permissions')
    : t('windowGuide.welcome', 'Welcome to Murcott')

  function play(enabled: boolean) {
    setPlaying(true)
    setSound(enabled)
    setSoundError(false)
    audio.current?.pause()
    if (!enabled) {
      return
    }
    const source = new Audio(chime)
    source.volume = 0.4
    audio.current = source
    void source.play().catch(() => {
      if (audio.current === source) {
        setSoundError(true)
        setSound(false)
      }
    })
  }
  useEffect(() => () => audio.current?.pause(), [])
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
  }, [permissions, playing])
  async function advance(page: 'permissions' | 'agent_surface' | 'welcome' | 'later') {
    if (busy) {
      return
    }
    audio.current?.pause()
    setBusy(true)
    setFailed(false)
    try {
      const result = await window.api.onboarding.update(
        page === 'later'
          ? { closedAt: Date.now(), outcome: 'dismissed', checklist: { dismissed: true } }
          : { windowPage: page }
      )
      setPlaying(false)
      setSound(false)
      onOnboardingChange(result)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const next = () => void advance(permissions ? 'agent_surface' : 'permissions')
  return (
    <section
      ref={panel}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      data-onboarding-overlay=""
      data-onboarding-modal=""
      data-window-guide={onboarding.windowPage}
      className="fixed inset-0 z-[100] flex flex-col bg-background text-foreground outline-none"
      onKeyDown={(event) => {
        if (language || skip || isImeOwnedKeyboardEvent(event.nativeEvent)) {
          return
        }
        if (event.key === 'Escape' || isScreenSubmitShortcut(event)) {
          event.preventDefault()
          event.stopPropagation()
          if (event.repeat) {
            return
          }
          if (event.key === 'Escape' && permissions) {
            setSkip(true)
          } else {
            next()
          }
        }
      }}
    >
      <div className="h-8 shrink-0" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
      <div className="absolute right-6 top-6 z-10 flex items-center gap-3">
        <OnboardingLanguageSwitcher offer={null} open={language} onOpenChange={setLanguage} />
        {!permissions && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={next}>
            {t('windowGuide.skipIntro', 'Skip intro')}
          </Button>
        )}
      </div>
      {permissions ? (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek px-6 pt-10">
          <div className="max-w-md mx-auto">
            <WindowPermissions />
          </div>
        </div>
      ) : (
        <div className="relative isolate flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 text-center">
          <div className="window-welcome-light absolute inset-0 -z-10" aria-hidden="true" />
          {!playing ? (
            <div className="flex max-w-sm flex-col items-center gap-4">
              <Headphones className="size-8 text-muted-foreground" strokeWidth={1.5} />
              <h1 className="text-2xl font-semibold">
                {t('windowGuide.ready', 'Ready to get started?')}
              </h1>
              <p className="text-sm text-muted-foreground">
                {t(
                  'windowGuide.soundHint',
                  'The introduction includes a short chime. You can also watch in silence.'
                )}
              </p>
              <div className="mt-2 flex flex-wrap justify-center gap-3">
                <Button variant="outline" onClick={() => play(true)}>
                  <Volume2 />
                  {t('windowGuide.withSound', 'Play with sound')}
                </Button>
                <Button onClick={() => play(false)}>
                  <VolumeX />
                  {t('windowGuide.silent', 'Continue silently')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="window-welcome-reveal flex flex-col items-center gap-5">
              <img className="size-20 invert dark:invert-0" alt="" src={logo} />
              <h1 className="text-5xl font-semibold">Murcott</h1>
              <p className="text-base text-muted-foreground">
                {t('windowGuide.tagline', 'Your projects, terminals, and agents in one workspace.')}
              </p>
              <Button className="mt-4" disabled={busy} onClick={next}>
                {t('windowGuide.begin', 'Start now')}
              </Button>
              {soundError && (
                <p role="status" className="text-sm">
                  {t(
                    'windowGuide.soundFailed',
                    'The chime could not play. You can continue silently.'
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {failed && (
        <p role="alert" className="text-center text-sm text-destructive">
          {t('windowGuide.saveFailed', 'Could not save progress. Try again.')}
        </p>
      )}
      <footer className="flex shrink-0 items-center justify-between gap-3 p-6">
        <Button variant="ghost" disabled={busy} onClick={() => setSkip(true)}>
          {t('windowGuide.later', 'Set up later')}
        </Button>
        {permissions ? (
          <div className="flex gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => void advance('welcome')}>
              {t('windowGuide.back', 'Back')}
            </Button>
            <Button disabled={busy} onClick={next}>
              {t('windowGuide.next', 'Continue')}
            </Button>
          </div>
        ) : (
          playing && (
            <Button variant="ghost" size="sm" onClick={() => play(!sound)}>
              {sound ? (
                <>
                  <VolumeX />
                  {t('windowGuide.mute', 'Mute')}
                </>
              ) : (
                <>
                  <Volume2 />
                  {t('windowGuide.playChime', 'Play chime')}
                </>
              )}
            </Button>
          )
        )}
      </footer>
      <OnboardingSkipConfirmationDialog
        open={skip}
        onOpenChange={setSkip}
        onSkip={() => {
          setSkip(false)
          void advance('later')
        }}
      />
    </section>
  )
}
