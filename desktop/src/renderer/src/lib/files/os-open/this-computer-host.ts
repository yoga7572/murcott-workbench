import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

/**
 * The host the Murcott window starts for itself. The page talks to it the way it talks to a paired
 * server, but its files are on this computer: Finder and the person's editor can have them.
 */
export const THIS_COMPUTER_ENVIRONMENT_ID = 'murcott-local'
export const THIS_COMPUTER_HOST_ID = toRuntimeExecutionHostId(THIS_COMPUTER_ENVIRONMENT_ID)

export function isThisComputerEnvironment(environmentId: string | null | undefined): boolean {
  return environmentId?.trim() === THIS_COMPUTER_ENVIRONMENT_ID
}

export function isThisComputerHost(hostId: string | null | undefined): boolean {
  return hostId === THIS_COMPUTER_HOST_ID
}
