import { join } from 'node:path'
import { prepareMurcottdSecretStore } from '../host-runtime/murcottd-host-adapters'

export async function prepareMurcottdSecretStoreAndMigrate(userDataPath: string): Promise<void> {
  const { getSecretStore } = await import('../../../shared/secure-storage/secret-store')
  const { reportSecretProtectionGap } = await import('../../host/secret-protection-report')
  const { migratePlaintextCredentials, murcottdCredentialRoot } =
    await import('./murcottd-plaintext-credential-migration')
  // Keep sealing keys outside disposable MURCOTT_USER_DATA roots.
  if (await prepareMurcottdSecretStore(murcottdCredentialRoot(), userDataPath)) {
    await migratePlaintextCredentials(getSecretStore())
  }
  reportSecretProtectionGap({ dataFile: join(userDataPath, 'murcott-data.json') })
}
