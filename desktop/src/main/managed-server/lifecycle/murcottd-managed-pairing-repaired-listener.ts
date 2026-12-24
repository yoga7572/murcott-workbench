let listener: (environmentId: string) => void | Promise<void> = () => {}

export function setManagedMurcottdPairingRepairedListener(
  next: (environmentId: string) => void | Promise<void>
): void {
  listener = next
}

export function notifyManagedMurcottdPairingRepaired(environmentId: string): void | Promise<void> {
  return listener(environmentId)
}
