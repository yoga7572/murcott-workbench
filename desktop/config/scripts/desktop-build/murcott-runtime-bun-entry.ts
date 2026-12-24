import process from 'node:process'
import {
  isMurcottInternalChildName,
  MURCOTT_INTERNAL_CHILD_FLAG
} from '../../../src/shared/runtime/murcottd-internal-child'
import { enableZodJitlessForBunAot } from '../../../src/shared/schema/lazy-zod-schema'

enableZodJitlessForBunAot()

async function runCli(args: readonly string[]): Promise<void> {
  process.argv = [process.argv[0] ?? process.execPath, process.execPath, ...args]
  const cliCwd =
    typeof process.env.MURCOTT_CLI_CWD === 'string' && process.env.MURCOTT_CLI_CWD.length > 0
      ? process.env.MURCOTT_CLI_CWD
      : process.cwd()
  if (args[0] === 'mcp' && args[1] === 'stdio-bridge') {
    const { main } = await import('../../../src/cli/index')
    await main([...args], cliCwd)
    return
  }
  await import('../../../src/cli/runtime/app-launch/packaged-cli-interpreter')
  const { runCliExecutable } = await import('../../../src/cli/cli-main')
  await runCliExecutable([...args], cliCwd)
}

async function bootDesktopBunAotRuntime(): Promise<void> {
  if (process.argv[2] === MURCOTT_INTERNAL_CHILD_FLAG) {
    const childName = process.argv[3] ?? ''
    const remainingArgs = process.argv.slice(4)
    if (!isMurcottInternalChildName(childName)) {
      process.stderr.write(`Unknown internal Murcott child target: ${childName}\n`)
      process.exit(1)
    }
    if (childName === 'cli') {
      await runCli(remainingArgs)
      return
    }
    // Bun reads BUN_OPTIONS before JS starts; clear our internal --smol marker on non-CLI internal children only.
    if (process.env.BUN_OPTIONS === '--smol') {
      delete process.env.BUN_OPTIONS
    }
    const { dispatchMurcottdInternalMainChild } =
      await import('../murcottd-distribution/server-bundle/murcottd-internal-child-dispatch')
    await dispatchMurcottdInternalMainChild(childName, remainingArgs)
    return
  }

  // Default mode: act directly as the `murcott-shell` CLI binary.
  await runCli(process.argv.slice(2))
}

void bootDesktopBunAotRuntime().catch((error: unknown) => {
  console.error('[murcott-runtime] Fatal startup error:', error)
  process.exit(1)
})
