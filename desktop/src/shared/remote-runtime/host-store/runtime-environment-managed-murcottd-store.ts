import type * as core from './runtime-environment-managed-murcottd-operations'
import { submitEnvironmentStoreCommand } from './runtime-environment-store-worker-client'

export async function addManagedMurcottdEnvironment(
  ...args: Parameters<typeof core.addManagedMurcottdEnvironment>
): Promise<ReturnType<typeof core.addManagedMurcottdEnvironment>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'addManagedMurcottdEnvironment',
    args
  })
  if (reply.operation !== 'addManagedMurcottdEnvironment') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function removeManagedMurcottdEnvironment(
  ...args: Parameters<typeof core.removeManagedMurcottdEnvironment>
): Promise<ReturnType<typeof core.removeManagedMurcottdEnvironment>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'removeManagedMurcottdEnvironment',
    args
  })
  if (reply.operation !== 'removeManagedMurcottdEnvironment') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function refreshManagedMurcottdPairing(
  ...args: Parameters<typeof core.refreshManagedMurcottdPairing>
): Promise<ReturnType<typeof core.refreshManagedMurcottdPairing>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'refreshManagedMurcottdPairing',
    args
  })
  if (reply.operation !== 'refreshManagedMurcottdPairing') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function moveManagedMurcottdLocalPort(
  ...args: Parameters<typeof core.moveManagedMurcottdLocalPort>
): Promise<ReturnType<typeof core.moveManagedMurcottdLocalPort>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'moveManagedMurcottdLocalPort',
    args
  })
  if (reply.operation !== 'moveManagedMurcottdLocalPort') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}

export async function recordManagedMurcottdMigration(
  ...args: Parameters<typeof core.recordManagedMurcottdMigration>
): Promise<ReturnType<typeof core.recordManagedMurcottdMigration>> {
  const reply = await submitEnvironmentStoreCommand({
    operation: 'recordManagedMurcottdMigration',
    args
  })
  if (reply.operation !== 'recordManagedMurcottdMigration') {
    throw new Error('Unexpected environment store response')
  }
  return reply.value
}
