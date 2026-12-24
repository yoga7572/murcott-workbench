import { stripCredentialsFromMessage } from '../../git/remotes/git-remote-error'
import type { MurcottVmRecipe } from '../../workspace-setup/murcott-yaml-hook-types'

export function getProvisionedRootRecipeRepoUrl(
  checkoutMode: MurcottVmRecipe['checkoutMode'],
  remoteUrl: string | undefined
): string | undefined {
  if (checkoutMode !== 'provisioned-root' || !remoteUrl) {
    return undefined
  }
  return stripCredentialsFromMessage(remoteUrl)
}
