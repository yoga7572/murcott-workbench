import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../../../../shared/murcott-profiles/account-deletion'
import type { MurcottProfileAuthStatus } from '../../../../../../shared/murcott-profiles/murcott-profiles'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { MurcottUninstallPanel } from '../uninstall/MurcottUninstallSection'
import type { MurcottUninstallModel } from '../uninstall/use-murcott-uninstall'
import { DeleteAccountDialog } from './DeleteAccountDialog'
import { DeleteAccountSection } from './DeleteAccountSection'

const EMAIL = 'jane@example.com'

const CONNECTED_AUTH_STATUS: MurcottProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'prof_1',
    userId: 'usr_1',
    email: EMAIL,
    displayName: 'Jane Cooper',
    linkedAt: 1_700_000_000_000
  },
  capabilities: {
    flags: { 'account.selfDelete': true },
    refreshedAt: 1_700_000_000_000,
    consoleOrigin: 'https://console.murcott.invalid'
  }
}

const READY_PREVIEW: AccountDeletionPreviewResult = {
  status: 'ok',
  preview: {
    email: EMAIL,
    blocked: false,
    blockerReason: null,
    teams: []
  }
}

const noop = (): void => {}

const UNINSTALL_PREVIEW_MODEL: MurcottUninstallModel = {
  plan: {
    installKind: 'mac-app',
    agents: [
      {
        agent: 'claude',
        paths: [{ path: '~/.claude/settings.json', murcottData: null }],
        state: 'present',
        detail: null
      }
    ],
    cliCommand: {
      commandName: 'murcott-shell',
      location: '/usr/local/bin/murcott-shell',
      state: 'present',
      detail: null
    },
    backgroundService: null,
    hookScripts: null,
    hosts: [],
    terminalDaemon: {
      location: '~/Library/Application Support/murcott-shell/daemon',
      state: 'present',
      detail: null
    },
    otherMurcottBuildName: null,
    appPath: '/Applications/Murcott.app',
    removeAppCommand: null
  },
  loadFailed: false,
  phase: 'idle',
  runningStep: null,
  retrying: new Set(),
  start: noop,
  retry: noop,
  reload: noop,
  finish: noop
}

function stubAccountDeletionApi(
  preview: () => Promise<AccountDeletionPreviewResult>,
  start?: () => Promise<AccountDeletionStartResult>
): void {
  window.api.murcottProfiles.accountDeletionPreview = preview
  if (start) {
    window.api.murcottProfiles.accountDeletionStart = start
  }
}

async function typeEmailInDialog(value: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 60))
  const input = document.querySelector<HTMLInputElement>('#murcott-delete-account-form input')
  if (!input) {
    return
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 40))
}

async function submitDeleteInDialog(): Promise<void> {
  await typeEmailInDialog(EMAIL)
  const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')
  submit?.click()
  await new Promise((resolve) => setTimeout(resolve, 60))
}

export const advancedSection = defineFixture({
  width: 760,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  render: () => (
    <div className="settings-view-shell space-y-8 bg-background p-8 text-foreground">
      <SettingsGroup title="Uninstall">
        <MurcottUninstallPanel model={UNINSTALL_PREVIEW_MODEL} />
      </SettingsGroup>
      <SettingsGroup title="Murcott account">
        <DeleteAccountSection />
      </SettingsGroup>
    </div>
  )
})

export const checking = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(() => new Promise<AccountDeletionPreviewResult>(() => {}))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const teamBlockerMember = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => ({
      status: 'ok',
      preview: {
        email: EMAIL,
        blocked: true,
        blockerReason: 'team',
        teams: [{ name: 'Acme', role: 'member' }]
      }
    }))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const teamBlockerOwner = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => ({
      status: 'ok',
      preview: {
        email: EMAIL,
        blocked: true,
        blockerReason: 'team',
        teams: [{ name: 'Acme', role: 'owner' }]
      }
    }))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const manualReviewBlocker = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => ({
      status: 'ok',
      preview: {
        email: EMAIL,
        blocked: true,
        blockerReason: 'catch_all',
        teams: []
      }
    }))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const confirmEmpty = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => READY_PREVIEW)
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const confirmTyped = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => READY_PREVIEW)
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: () => typeEmailInDialog(EMAIL)
})

export const errorBeforeFreeze = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(
      async () => READY_PREVIEW,
      async () => ({ status: 'failed', error: 'upstream_error', errorCode: 'upstream_error' })
    )
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: submitDeleteInDialog
})

export const errorAfterFreeze = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(
      async () => READY_PREVIEW,
      async () => ({ status: 'started_with_problem' })
    )
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: submitDeleteInDialog
})

export const unknownOutcome = defineFixture({
  width: 640,
  store: { murcottProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(
      async () => READY_PREVIEW,
      async () => ({ status: 'failed', error: 'network_timeout', errorCode: 'unknown_outcome' })
    )
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: submitDeleteInDialog
})
