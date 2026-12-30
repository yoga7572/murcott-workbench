import { useCallback, useEffect, useRef, useState } from 'react'
import { Accessibility, Activity, Check, MonitorUp, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import {
  windowBridge,
  type WindowPermission,
  type WindowPermissions as Permissions
} from '@/web/window-bridge'

export function WindowPermissions(): React.JSX.Element {
  const t = useTranslate()
  const guide = windowBridge()?.guide
  const [permissions, setPermissions] = useState<Permissions | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState<WindowPermission | null>(null)
  const [frames, setFrames] = useState<{ image: string; at: number }[]>([])
  const [index, setIndex] = useState(0)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    if (!guide) {
      return
    }
    const token = ++generation.current
    try {
      const status = await guide.permissions()
      if (token !== generation.current) {
        return
      }
      setPermissions(status)
      setPending((key) => (key && status[key] !== 'granted' ? key : null))
      setFailed(false)
    } catch {
      if (token === generation.current) {
        setPermissions(null)
        setFailed(true)
      }
    }
  }, [guide])
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    const off = guide?.onActivity((activity) =>
      setPermissions((value) => value && { ...value, activity })
    )
    return () => {
      off?.()
      window.removeEventListener('focus', refresh)
    }
  }, [guide, refresh])
  useEffect(() => {
    if (!pending) {
      return
    }
    const timer = setInterval(() => void refresh(), 3000)
    return () => clearInterval(timer)
  }, [pending, refresh])
  async function open(kind: WindowPermission) {
    if (!guide || busy) {
      return
    }
    setBusy(true)
    try {
      if (!(await guide.openPermission(kind))) {
        setFailed(true)
        return
      }
      setFailed(false)
      setPending(kind)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  async function activity(action: 'start' | 'stop' | 'clear' | 'review') {
    if (!guide || busy) {
      return
    }
    setBusy(true)
    try {
      const result = await guide.activity(action)
      setFailed(false)
      setPermissions((value) => value && { ...value, activity: result })
      setFrames(result.frames ?? [])
      setIndex(0)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const rows = [
    {
      id: 'accessibility',
      icon: Accessibility,
      title: t('windowGuide.accessibility', 'Accessibility'),
      description: t(
        'windowGuide.accessibilityHelp',
        'Allows access to the focused window and its controls. You can use chat and terminals without it.'
      )
    },
    {
      id: 'screen',
      icon: MonitorUp,
      title: t('windowGuide.screen', 'Screen recording'),
      description: t(
        'windowGuide.screenHelp',
        'Allows the recorder to capture the display. Granting access does not start recording.'
      )
    }
  ] as const
  const recorder = permissions?.activity
  return (
    <div className="space-y-5 text-sm" data-window-permissions="">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {t('windowGuide.permissions', 'System permissions')}
        </h1>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void refresh()}>
          <RotateCw className="size-3.5" />
          {t('windowGuide.recheck', 'Check again')}
        </Button>
      </div>
      <p className="text-muted-foreground leading-relaxed">
        {t(
          'windowGuide.permissionsHelp',
          'These permissions are optional. You can change them later in Settings → General → System permissions.'
        )}
      </p>
      {failed && (
        <p role="alert" className="text-destructive">
          {t(
            'windowGuide.checkFailed',
            'Unable to complete this action. Bring Murcott to the front and try again.'
          )}
        </p>
      )}
      {!permissions ? (
        !failed && <p role="status">{t('windowGuide.checking', 'Checking…')}</p>
      ) : !permissions.mac ? (
        <p>
          {t('windowGuide.otherPlatform', 'No macOS permissions are required on this computer.')}
        </p>
      ) : (
        <>
          <div className="divide-y divide-border">
            {rows.map(({ id, title, description, icon: Icon }) => (
              <div key={id} data-permission={id} className="flex gap-3 py-4 items-start">
                <div className="rounded-full bg-muted p-1.5 text-muted-foreground">
                  <Icon className="size-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <h2 className="font-medium">{title}</h2>
                  <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                    {description}
                  </p>
                  {permissions[id] === 'unknown' && (
                    <p className="mt-1 text-xs">
                      {t('windowGuide.unknown', 'Status unavailable.')}
                    </p>
                  )}
                  {permissions[id] === 'restricted' && (
                    <p className="mt-1 text-xs">
                      {t('windowGuide.restricted', 'Restricted by system policy.')}
                    </p>
                  )}
                  {permissions[id] === 'denied' && (
                    <p className="mt-1 text-xs">
                      {t('windowGuide.denied', 'Access is off in macOS.')}
                    </p>
                  )}
                  {pending === id && (
                    <p role="status" className="mt-2 text-xs">
                      {t(
                        'windowGuide.waiting',
                        'Allow Murcott in System Settings. Add it with + if missing, then reopen Murcott if macOS asks.'
                      )}
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant={permissions[id] === 'granted' ? 'ghost' : 'secondary'}
                  disabled={busy || permissions[id] === 'restricted'}
                  onClick={() => void open(id)}
                >
                  {permissions[id] === 'granted' ? (
                    <>
                      <Check />
                      {t('windowGuide.granted', 'Granted')}
                    </>
                  ) : (
                    t('windowGuide.grant', 'Grant')
                  )}
                </Button>
              </div>
            ))}
            <div className="flex gap-3 py-4 items-start">
              <div className="rounded-full bg-muted p-1.5 text-muted-foreground">
                <Activity className="size-4" />
              </div>
              <div className="flex-1 space-y-1">
                <h2 id="record-activity" className="font-medium">
                  {t('windowGuide.recorder', 'Activity recorder')}
                </h2>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {t(
                    'windowGuide.recorderHelp',
                    'Off by default. While Murcott is in front, save one image of the entire display every 15 seconds. The latest 12 images stay in memory until you clear them or close the window. No uploads or model calls.'
                  )}
                </p>
                {permissions.screen !== 'granted' && (
                  <p className="text-xs">
                    {t('windowGuide.requiresScreen', 'Requires Screen Recording permission.')}
                  </p>
                )}
                {recorder?.failed && (
                  <p role="alert" className="text-xs text-destructive">
                    {t(
                      'windowGuide.recordFailed',
                      'Recording stopped. Check screen access and try again.'
                    )}
                  </p>
                )}
                {recorder && recorder.count > 0 && (
                  <div className="flex items-center flex-wrap gap-2 pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void activity('review')}
                    >
                      {recorder.recording
                        ? t('windowGuide.stopReview', 'Stop and review')
                        : t('windowGuide.review', 'Review')}{' '}
                      ({recorder.count})
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => void activity('clear')}
                    >
                      {t('windowGuide.clear', 'Clear images')}
                    </Button>
                  </div>
                )}
              </div>
              <Switch
                aria-labelledby="record-activity"
                disabled={busy || (!recorder?.recording && permissions.screen !== 'granted')}
                checked={Boolean(recorder?.recording)}
                onCheckedChange={(value) => void activity(value ? 'start' : 'stop')}
              />
            </div>
          </div>
          {frames[index] && (
            <figure>
              <img
                className="w-full rounded-md border"
                src={frames[index].image}
                alt={t('windowGuide.captured', 'Recorded display')}
              />
              <figcaption className="flex items-center justify-between gap-2 mt-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={index === frames.length - 1}
                  onClick={() => setIndex(index + 1)}
                >
                  {t('windowGuide.older', 'Earlier')}
                </Button>
                <span className="tabular-nums">
                  {new Date(frames[index].at).toLocaleTimeString()}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={index === 0}
                  onClick={() => setIndex(index - 1)}
                >
                  {t('windowGuide.newer', 'Later')}
                </Button>
              </figcaption>
            </figure>
          )}
        </>
      )}
    </div>
  )
}
