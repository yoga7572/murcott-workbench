import { useState } from 'react'
import { BookOpen, CircleUserRound, Files, Info, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useMurcottProfileAuthStatusRefresh } from '@/components/murcott-profiles/use-murcott-profile-auth-status-refresh'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { MurcottProfileSignOutConfirmDialog } from '../../../murcott-profiles/MurcottProfileSignOutConfirmDialog'
import {
  MurcottSignInButton,
  MurcottSignInWaitNotice
} from '../../../murcott-profiles/MurcottSignInProgress'
import { isMurcottCloudConsoleAvailable } from '../../../../../../shared/murcott-cloud-console'
import {
  getDesktopReportingOrgIds,
  getMurcottCloudTeamCapabilities
} from '../../../../../../shared/murcott-profiles/murcott-cloud-team-policy'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { LinkedAccountsSettings } from './LinkedAccountsSettings'
import { MurcottConsoleRow } from './MurcottConsoleRow'
import { appStoreActions } from '@/store/actions'

export function accountStatusCopy(
  state: 'local' | 'unconfigured' | 'connected' | 'reconnect-required' | undefined,
  email: string | undefined,
  t: Translate = translate
): string {
  if (state === 'connected') {
    return email ?? t('auto.components.settings.murcottAccount.connected', 'Connected')
  }
  if (state === 'reconnect-required') {
    return t(
      'auto.components.settings.murcottAccount.reconnectRequired',
      'Your session expired. Sign in again to use cloud features.'
    )
  }
  if (state === 'unconfigured') {
    return t(
      'auto.components.settings.murcottAccount.unavailable',
      'Murcott sign-in is unavailable in this build.'
    )
  }
  if (state === 'local') {
    return t(
      'auto.components.settings.murcottAccount.signedOut',
      'Sign in to use Artifacts, Murcott Relay and other cloud features.'
    )
  }
  return t('auto.components.settings.murcottAccount.checking', 'Checking account status…')
}

function AccountBenefit({
  icon: Icon,
  title,
  description,
  className
}: {
  icon: typeof Files
  title: string
  description: string
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('flex items-start gap-3', className)}>
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="space-y-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
    </div>
  )
}

/** An Murcott account's row: who it is, its status line, then the row's actions. */
export function MurcottAccountHeader({
  name,
  line,
  children
}: {
  name: string | undefined
  line: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <CircleUserRound className="size-5" />
      </div>
      <div className="min-w-0 grow basis-48 space-y-1">
        <p className="text-sm font-medium">
          {name?.trim() || t('auto.components.settings.murcottAccount.account', 'Murcott account')}
        </p>
        <p className="text-xs text-muted-foreground wrap-anywhere">{line}</p>
      </div>
      {children}
    </div>
  )
}

export function MurcottAccountSettingsPane(): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const authStatus = useAppStoreKey('murcottProfileAuthStatus')
  const signOut = appStoreActions.signOutCurrentMurcottProfile
  const [signOutOpen, setSignOutOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const connected = authStatus?.state === 'connected'
  const canConnect = authStatus?.configured === true
  const teamCapabilities = getMurcottCloudTeamCapabilities(authStatus)
  const policy = teamCapabilities?.teamPolicy
  const reportingOrgIds = getDesktopReportingOrgIds(teamCapabilities)
  const reportingTeams =
    authStatus?.organizations
      ?.filter(({ orgId }) => reportingOrgIds.includes(orgId))
      .map(({ name }) => name) ?? []
  const showReporting = reportingOrgIds.length > 0
  const reportingDetails = t(
    'auto.components.settings.murcottAccount.reportingDetails',
    'Device reporting details'
  )

  useMurcottProfileAuthStatusRefresh()

  const confirmSignOut = async (): Promise<void> => {
    if (signingOut) {
      return
    }
    setSigningOut(true)
    const result = await signOut()
    setSigningOut(false)
    if (result) {
      setSignOutOpen(false)
    }
  }

  return (
    <>
      <div className="space-y-6">
        <MurcottAccountHeader
          name={authStatus?.cloud?.displayName}
          line={accountStatusCopy(authStatus?.state, authStatus?.cloud?.email, t)}
        >
          {connected ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={signingOut}
              onClick={() => setSignOutOpen(true)}
            >
              {t('auto.components.settings.murcottAccount.signOut', 'Sign out')}
            </Button>
          ) : (
            <MurcottSignInButton size="sm" disabled={!canConnect}>
              {authStatus?.state === 'reconnect-required'
                ? t('auto.components.settings.murcottAccount.signInAgain', 'Sign in again')
                : t('auto.components.settings.murcottAccount.signIn', 'Sign in to Murcott')}
            </MurcottSignInButton>
          )}
          {connected ? null : <MurcottSignInWaitNotice className="basis-full" />}
        </MurcottAccountHeader>

        {authStatus?.managedGate?.managed && (
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'auto.components.settings.murcottAccount.mdmManaged',
              'Sign-in is required on this device by your organization.'
            )}
          </p>
        )}

        {policy && (
          <div className="flex items-center gap-1 text-settings-detail text-muted-foreground">
            <p>
              {t(
                'auto.components.settings.murcottAccount.managed',
                'Your team manages some Murcott settings.'
              )}
            </p>
            {showReporting && (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={reportingDetails}
                  >
                    <Info aria-hidden className="size-3.5" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  aria-label={reportingDetails}
                  className="w-80 max-w-[calc(100vw-2rem)]"
                >
                  <div className="space-y-2 p-3 text-sm">
                    <p>
                      {reportingTeams.length === reportingOrgIds.length
                        ? t(
                            'auto.components.settings.murcottAccount.deviceReportNamedViewers',
                            'Owners and admins at {{teams}} can view reports from this device.',
                            { teams: new Intl.ListFormat(locale).format(reportingTeams) }
                          )
                        : t(
                            'auto.components.settings.murcottAccount.deviceReportViewers',
                            'Team owners and admins can view reports from this device.'
                          )}
                    </p>
                    <p>
                      {t(
                        'auto.components.settings.murcottAccount.reportingDisclosure',
                        'The Devices view shows your Murcott version, release channel, device name, platform, update status, required plugins Murcott couldn’t install, and when the device last reported.'
                      )}
                    </p>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        )}
        {isMurcottCloudConsoleAvailable(authStatus) ? <MurcottConsoleRow /> : null}
        {connected ? (
          <LinkedAccountsSettings hostId={LOCAL_EXECUTION_HOST_ID} hostName={null} />
        ) : null}

        <div className="@container/benefits space-y-4 border-t border-border/60 pt-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
            {t(
              'auto.components.settings.murcottAccount.benefitsTitle',
              'Included with your account'
            )}
          </p>
          <div className="space-y-5">
            <div className="grid gap-5 @min-[480px]/benefits:grid-cols-2 @min-[480px]/benefits:gap-0 @min-[480px]/benefits:divide-x @min-[480px]/benefits:divide-border/60">
              <AccountBenefit
                icon={Files}
                className="@min-[480px]/benefits:pr-6"
                title={t(
                  'auto.components.settings.murcottAccount.artifactsTitle',
                  'Artifact sharing'
                )}
                description={t(
                  'auto.components.settings.murcottAccount.artifactsDescription',
                  'Publish HTML and Markdown files, then manage every shared link from Murcott.'
                )}
              />
              <AccountBenefit
                icon={Smartphone}
                className="@min-[480px]/benefits:pl-6"
                title={t('auto.components.settings.murcottAccount.relayTitle', 'Murcott Relay')}
                description={t(
                  'auto.components.settings.murcottAccount.relayDescription',
                  'Connect Murcott Mobile to this desktop across cellular or any Wi-Fi.'
                )}
              />
            </div>
            {/* Put the third benefit below at full width so it cannot squeeze the existing pair. */}
            <AccountBenefit
              icon={BookOpen}
              className="border-t border-border/60 pt-5"
              title={t('auto.components.settings.murcottAccount.skillsTitle', 'Skill sharing')}
              description={t(
                'auto.components.settings.murcottAccount.skillsDescription',
                'Share skills through an unlisted link and install them on other devices.'
              )}
            />
          </div>
        </div>
      </div>

      <MurcottProfileSignOutConfirmDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        onConfirm={() => void confirmSignOut()}
        signingOut={signingOut}
      />
    </>
  )
}
