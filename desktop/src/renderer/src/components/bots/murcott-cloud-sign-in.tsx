// The one way a bot surface asks for Murcott sign-in before an Murcott Cloud feature: a reason, Sign in that
// opens the browser right away, then the action the owner started carries on in the same place.
import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { MurcottSignInWaitNotice } from '@/components/murcott-profiles/MurcottSignInProgress'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useMurcottCloudSignedOut } from './murcott-cloud-signed-out'
import { appStoreActions } from '@/store/actions'

/** Runs `work` with `busy` set true until it settles, however it ends. */
async function whileBusy(setBusy: (busy: boolean) => void, work: () => Promise<unknown>) {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

/** Signs in through the browser, then runs `onSignedIn`; busy from the click until both are done. */
function useSignInThen(
  onSignedIn?: () => unknown,
  onSignInStart?: (attempt: Promise<void>) => void
): { start: () => void; busy: boolean } {
  const connect = appStoreActions.connectCurrentMurcottProfile
  const signingIn = useAppStoreKey('murcottProfileSignInProgress', (murcottProfileSignInProgress) =>
    Boolean(murcottProfileSignInProgress)
  )
  const [pending, setPending] = useState(false)
  const start = (): void => {
    const attempt = whileBusy(setPending, async () => {
      if ((await connect())?.status === 'connected') {
        await onSignedIn?.()
      }
    })
    onSignInStart?.(attempt)
  }
  return { start, busy: pending || signingIn }
}

function SignInButton({
  busy,
  onClick,
  children,
  disabled,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  busy: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button {...props} type="button" disabled={busy || disabled} onClick={onClick}>
      {busy ? (
        <>
          <Loader2 className="animate-spin" />
          {t('auto.components.MurcottSignInProgress.signingIn', 'Signing in…')}
        </>
      ) : (
        (children ?? t('bots.cloudSignIn.signIn', 'Sign in'))
      )}
    </Button>
  )
}

/** Sign in, for a dialog that draws its own ask; `onSignedIn` carries on once signed in. */
export function MurcottCloudSignInButton({
  onSignedIn,
  ...props
}: Omit<React.ComponentProps<typeof SignInButton>, 'onClick' | 'busy'> & {
  onSignedIn?: () => unknown
}): React.JSX.Element {
  const { start, busy } = useSignInThen(onSignedIn)
  return <SignInButton {...props} busy={busy} onClick={start} />
}

/** "<what> connects through Murcott Cloud. Sign in to Murcott to continue." */
export function murcottCloudSignInReason(what: 'slack' | 'github' | 'linear' | 'discord'): string {
  switch (what) {
    case 'slack':
      return translate(
        'bots.cloudSignIn.slack',
        'Slack connects through Murcott Cloud. Sign in to Murcott to continue.'
      )
    case 'github':
      return translate(
        'bots.cloudSignIn.github',
        'GitHub connects through Murcott Cloud. Sign in to Murcott to continue.'
      )
    case 'linear':
      return translate(
        'bots.cloudSignIn.linear',
        'Linear connects through Murcott Cloud. Sign in to Murcott to continue.'
      )
    case 'discord':
      return translate(
        'bots.cloudSignIn.discord',
        'Discord connects through Murcott Cloud. Sign in to Murcott to continue.'
      )
  }
}

/** A dialog's whole body while it waits on sign-in: title, one line of why, Cancel then Sign in. */
export function MurcottCloudSignInDialogBody({
  title,
  reason,
  onCancel,
  onSignedIn,
  onSignInStart,
  corner
}: {
  title: string
  reason: string
  onCancel: () => void
  /** Carries on with what the dialog was opened for; the dialog stays as it is until it settles. */
  onSignedIn?: () => unknown
  onSignInStart?: (attempt: Promise<void>) => void
  /** A button on the title's line, e.g. a setup's Minimize while it still follows something. */
  corner?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { start, busy } = useSignInThen(onSignedIn, onSignInStart)
  return (
    <>
      <DialogHeader>
        {corner ? (
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="min-w-0 flex-1">{title}</DialogTitle>
            {corner}
          </div>
        ) : (
          <DialogTitle>{title}</DialogTitle>
        )}
        <DialogDescription>{reason}</DialogDescription>
      </DialogHeader>
      <MurcottSignInWaitNotice />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('bots.cloudSignIn.cancel', 'Cancel')}
        </Button>
        <SignInButton autoFocus busy={busy} onClick={start} />
      </DialogFooter>
    </>
  )
}

const unframed = (body: React.JSX.Element): React.ReactNode => body

/**
 * A setup dialog that needs Murcott Cloud: signed out it asks first, and once signed in shows `children`,
 * which start their setup then. `resume` re-reads what the sign-in changed before they show.
 */
export function MurcottCloudSignInGate({
  hostId,
  title,
  reason,
  onCancel,
  onSignInStart,
  resume,
  frame = unframed,
  corner,
  children
}: {
  hostId?: ExecutionHostId
  title: string
  reason: string
  onCancel: () => void
  onSignInStart?: (attempt: Promise<void>) => void
  resume?: () => Promise<unknown>
  /** The ask's button on the title's line (see MurcottCloudSignInDialogBody). */
  corner?: React.ReactNode
  /** Wraps the ask, for a dialog whose `children` bring their own content frame. */
  frame?: (body: React.JSX.Element) => React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const needsSignIn = useMurcottCloudSignedOut(hostId)
  const [resuming, setResuming] = useState(false)
  if (!needsSignIn && !resuming) {
    return <>{children}</>
  }
  return (
    <>
      {frame(
        <MurcottCloudSignInDialogBody
          title={title}
          reason={reason}
          onCancel={onCancel}
          onSignedIn={() => whileBusy(setResuming, async () => resume?.())}
          onSignInStart={onSignInStart}
          corner={corner}
        />
      )}
    </>
  )
}

/** An inline place's ask: one short phrase and Sign in on the surface's own row; `link` reads as a
 *  quiet hint, ending on Sign in. */
export function MurcottCloudSignInLine({
  text,
  onSignedIn,
  link = false,
  className
}: {
  text: string
  onSignedIn?: () => unknown
  link?: boolean
  className?: string
}): React.JSX.Element {
  const { start, busy } = useSignInThen(onSignedIn)
  const waiting = useAppStoreKey('murcottProfileSignInProgress', (murcottProfileSignInProgress) =>
    Boolean(murcottProfileSignInProgress?.link)
  )
  if (waiting) {
    return <MurcottSignInWaitNotice className={className} />
  }
  return (
    <div
      role="status"
      className={cn('flex items-center gap-2 text-xs text-muted-foreground', className)}
    >
      {link ? (
        <p className="min-w-0 flex-1">
          {text}
          <span aria-hidden> · </span>
          <SignInButton variant="link" size="inlineText" busy={busy} onClick={start} />
        </p>
      ) : (
        <>
          <p className="min-w-0 flex-1">{text}</p>
          <SignInButton variant="outline" size="xs" busy={busy} onClick={start} />
        </>
      )}
    </div>
  )
}

/** How a connector row reads while this computer is signed out of Murcott. */
export function signedOutConnectorFace(): {
  description: string
  status: { label: string; tone: 'neutral' }
} {
  return {
    description: translate('bots.cloudSignIn.paused', 'Paused while signed out'),
    status: { label: translate('bots.cloudSignIn.needsSignIn', 'Needs sign-in'), tone: 'neutral' }
  }
}
