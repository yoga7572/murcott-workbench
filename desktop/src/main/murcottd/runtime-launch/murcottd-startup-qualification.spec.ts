import { readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-managed-launch-env'
import {
  consumeMurcottdStartupQualification,
  isQualifiableMurcottdSlot,
  murcottdStartupQualificationKey,
  murcottdStartupQualificationUnchangedBy,
  recordMurcottdStartupQualification
} from './murcottd-startup-qualification'
import { createQualifiableMurcottdSlot } from './testing/qualifiable-murcottd-slot-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

/** Same length and same mtime: only the inode change time tells the files apart. */
async function rewriteInPlace(path: string): Promise<void> {
  const before = await stat(path)
  const text = await readFile(path, 'utf8')
  await writeFile(path, text.replace(/^\/\//, '/*').replace(/\n$/, '*'))
  await utimes(path, before.atime, before.mtime)
}

describe('startup qualification of a standalone slot', () => {
  it('admits only a slot directly under the serving profile, or a managed one', async () => {
    const { userDataPath, slotDir } = await createQualifiableMurcottdSlot()
    const profile = { MURCOTT_USER_DATA: userDataPath }

    expect(await isQualifiableMurcottdSlot(slotDir, profile, undefined)).toBe(true)
    expect(
      await isQualifiableMurcottdSlot(
        slotDir,
        { MURCOTT_USER_DATA: join(userDataPath, 'other') },
        undefined
      )
    ).toBe(false)
    expect(
      await isQualifiableMurcottdSlot(
        join(userDataPath, '.murcott-remote', 'runtimes'),
        profile,
        undefined
      )
    ).toBe(false)
    expect(
      await isQualifiableMurcottdSlot('/opt/murcott-server/murcottd', profile, undefined)
    ).toBe(false)

    // A data root configured through a link owns the same slots, whichever spelling the slot has.
    const alias = `${userDataPath}-alias`
    await symlink(userDataPath, alias)
    cleanups.push(() => rm(alias, { force: true }))
    const aliased = { MURCOTT_USER_DATA: alias }
    expect(await isQualifiableMurcottdSlot(slotDir, aliased, undefined)).toBe(true)
    expect(
      await isQualifiableMurcottdSlot(
        join(alias, '.murcott-remote', basename(slotDir)),
        profile,
        undefined
      )
    ).toBe(true)
    expect(
      await isQualifiableMurcottdSlot('/opt/murcott-server/murcottd', aliased, undefined)
    ).toBe(false)
    expect(
      await isQualifiableMurcottdSlot(
        '/opt/murcott-server/murcottd',
        { [MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV]: '/x' },
        undefined
      )
    ).toBe(true)
  })

  it('vouches once for a slot the full check left untouched', async () => {
    const { slotDir, version } = await createQualifiableMurcottdSlot()

    const { key } = await murcottdStartupQualificationUnchangedBy(
      slotDir,
      version,
      async () => 'checked'
    )
    expect(key).not.toBeNull()
    await recordMurcottdStartupQualification(slotDir, key!)

    const atLaunch = await murcottdStartupQualificationKey(slotDir, version)
    expect(await consumeMurcottdStartupQualification(slotDir, atLaunch)).toBe(true)
    expect(await consumeMurcottdStartupQualification(slotDir, atLaunch)).toBe(false)
  })

  it('does not vouch when a file changed while the full check ran', async () => {
    const { slotDir, version, artifacts } = await createQualifiableMurcottdSlot()

    const { key } = await murcottdStartupQualificationUnchangedBy(slotDir, version, () =>
      rewriteInPlace(join(slotDir, artifacts[0]))
    )

    expect(key).toBeNull()
  })

  it.each(['artifact', 'runtime', 'environment'] as const)(
    'requires the full check again after the %s changes',
    async (changed) => {
      const { slotDir, version, artifacts, userDataPath } = await createQualifiableMurcottdSlot()
      const runtime = join(userDataPath, 'node')
      await writeFile(runtime, '// runtime 1\n')
      const env = { TMPDIR: '/tmp/one' }
      await recordMurcottdStartupQualification(
        slotDir,
        await murcottdStartupQualificationKey(slotDir, version, env, runtime)
      )

      if (changed === 'artifact') {
        await rewriteInPlace(join(slotDir, artifacts.at(-1)!))
      } else if (changed === 'runtime') {
        await rewriteInPlace(runtime)
      }
      const atLaunch = await murcottdStartupQualificationKey(
        slotDir,
        version,
        changed === 'environment' ? { TMPDIR: '/tmp/two' } : env,
        runtime
      )

      expect(await consumeMurcottdStartupQualification(slotDir, atLaunch)).toBe(false)
    }
  )

  it.each([
    [
      'MURCOTT_USE_RUST_PTY_HOST',
      { MURCOTT_USE_RUST_PTY_HOST: '1' },
      { MURCOTT_USE_RUST_PTY_HOST: '0' }
    ],
    [
      'MURCOTT_TERMINAL_HOST_BIN',
      { MURCOTT_TERMINAL_HOST_BIN: '/a/murcott-terminal-host' },
      { MURCOTT_TERMINAL_HOST_BIN: '/b/murcott-terminal-host' }
    ]
  ] as const)(
    'invalidates qualification when %s changes',
    async (_name, initialEnv, changedEnv) => {
      const { slotDir, version, userDataPath } = await createQualifiableMurcottdSlot()
      const runtime = join(userDataPath, 'node')
      await writeFile(runtime, '// runtime 1\n')
      await recordMurcottdStartupQualification(
        slotDir,
        await murcottdStartupQualificationKey(slotDir, version, initialEnv, runtime)
      )

      const atLaunch = await murcottdStartupQualificationKey(slotDir, version, changedEnv, runtime)
      expect(await consumeMurcottdStartupQualification(slotDir, atLaunch)).toBe(false)
    }
  )
})
