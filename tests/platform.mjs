// Differences between the machines that run these tests.
import { existsSync } from 'node:fs'

export function macOnly(reason) {
  return process.platform === 'darwin' ? false : 'macOS only: ' + reason
}

export const SHELL_HERE = existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh'
