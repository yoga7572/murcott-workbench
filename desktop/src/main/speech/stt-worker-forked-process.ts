import { dirname } from 'node:path'
import { spawnProcess } from '@murcott/process-host'
import { forkProcess } from '@murcott/process-host/fork-process'
import {
  isBunAotExecutable,
  isBunStandaloneRuntime
} from '../../shared/runtime/bun-compiled-executable'
import { nodeModeEnv } from '../../shared/runtime/install-sibling-require'
import { buildMurcottInternalChildArgs } from '../../shared/runtime/murcottd-internal-child'
import { getSttWorkerPath } from './stt-worker-paths'
import {
  logSttWorkerStderr,
  sttWorkerEnv,
  SttWorkerChildProcess,
  type SttWorkerProcess
} from './stt-worker-process'

/** For murcottd, which has no Electron utility processes. */
export function spawnSttForkedProcess(options: { cpuOnly: boolean }): SttWorkerProcess {
  const modulePath = getSttWorkerPath()
  const child = isBunAotExecutable()
    ? spawnProcess({
        program: process.execPath,
        args: buildMurcottInternalChildArgs('run-script', [modulePath]),
        cwd: dirname(process.execPath),
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: nodeModeEnv(sttWorkerEnv(options))
      })
    : forkProcess({
        modulePath,
        cwd: dirname(process.execPath),
        // Structured clone keeps feed audio a Float32Array.
        serialization: 'advanced',
        execArgv: isBunStandaloneRuntime() ? [] : ['--max-semi-space-size=4'],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: nodeModeEnv(sttWorkerEnv(options))
      })
  const kill = (): void => {
    child.kill('SIGKILL')
  }
  const worker = new SttWorkerChildProcess({
    // The callback swallows sends that race the child's exit; exit reports the failure.
    send: (message) => child.connected && child.send(message, () => undefined),
    kill
  })
  // A child stuck in native code can't hear the IPC disconnect, so murcottd's exit takes it down.
  process.once('exit', kill)
  child.once('close', () => process.off('exit', kill))
  logSttWorkerStderr(child.stderr)
  child.on('message', (message) => worker.receiveMessage(message))
  // Exit or close follows every failure that matters and reports it; unheard, 'error' would throw.
  child.on('error', () => undefined)
  // A failed spawn can emit close without exit.
  child.on('exit', (code) => worker.receiveExit(code))
  child.on('close', (code) => worker.receiveExit(code))
  return worker
}
