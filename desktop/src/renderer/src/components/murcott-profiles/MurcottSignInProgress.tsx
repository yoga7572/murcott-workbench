import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '../ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

function showCopyError(error: unknown): void {
  console.warn('Could not copy the Murcott sign-in link:', error)
  toast.error(
    translate('auto.components.MurcottSignInProgress.copyFailed', 'Could not copy the link.')
  )
}

export function MurcottSignInButton({
  children,
  disabled,
  onConnected,
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'onClick' | 'type'> & {
  onConnected?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const connect = appStoreActions.connectCurrentMurcottProfile
  const signingIn = useAppStoreKey('murcottProfileSignInProgress', (murcottProfileSignInProgress) =>
    Boolean(murcottProfileSignInProgress)
  )
  const mountedRef = useMountedRef()
  return (
    <Button
      {...props}
      type="button"
      disabled={disabled || signingIn}
      onClick={() => {
        void connect().then((result) => {
          if (mountedRef.current && result?.status === 'connected') {
            onConnected?.()
          }
        })
      }}
    >
      {signingIn ? (
        <>
          <Loader2 className="animate-spin" />
          {t('auto.components.MurcottSignInProgress.signingIn', 'Signing in…')}
        </>
      ) : (
        children
      )}
    </Button>
  )
}

export function MurcottSignInWaitNotice({
  className,
  cancelLabel
}: {
  className?: string
  cancelLabel?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const link = useAppStoreKey(
    'murcottProfileSignInProgress',
    (murcottProfileSignInProgress) => murcottProfileSignInProgress?.link
  )
  if (!link) {
    return null
  }
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-0.5 text-xs text-muted-foreground',
        className
      )}
    >
      <span className="pr-2">
        {t('auto.components.MurcottSignInProgress.waiting', 'Waiting for sign-in in your browser')}
      </span>
      <span aria-hidden>·</span>
      <CopyTextButton
        variant="link"
        showLabel
        text={link}
        label={t('auto.components.MurcottSignInProgress.copyLink', 'Copy sign-in link')}
        onCopyError={showCopyError}
      />
      <span aria-hidden>·</span>
      <Button
        type="button"
        variant="link"
        size="xs"
        onClick={() => void window.api.murcottProfiles.cancelSignIn().catch(() => {})}
      >
        {cancelLabel ?? t('auto.components.MurcottSignInProgress.cancel', 'Cancel')}
      </Button>
    </div>
  )
}
