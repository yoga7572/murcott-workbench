import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ignoreFolderSetupRunners,
  newFolderSetupRunnerPath
} from '../../../workspace-hooks/folder-setup-runner-files'
import { assertRealTaskFolderRoot, finalizeTaskFolderRootRemoval } from './task-folder-symlink'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

async function taskRootWithSetupRunner(): Promise<{ root: string; manifest: string }> {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'murcott-task-root-removal-'))
  tempDirs.push(parent)
  const root = path.join(parent, 'feat-runner')
  const runner = newFolderSetupRunnerPath(root, 'repo-1::/projects/acme::workspace:abc-123', 'sh')
  await fs.mkdir(path.dirname(runner), { recursive: true })
  await ignoreFolderSetupRunners(path.dirname(path.dirname(runner)))
  await fs.writeFile(runner, '#!/bin/sh\n')
  const manifest = path.join(root, '.murcott-task-folder.json')
  await fs.writeFile(manifest, '{}')
  return { root, manifest }
}

describe('finalizeTaskFolderRootRemoval', () => {
  it('removes a root whose .murcott-shell/ holds only the setup runners Murcott wrote', async () => {
    const { root, manifest } = await taskRootWithSetupRunner()

    await finalizeTaskFolderRootRemoval(await assertRealTaskFolderRoot(root), root, manifest)

    await expect(fs.lstat(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps files in .murcott-shell/ that Murcott did not write, and never follows a linked runner dir', async () => {
    const { root, manifest } = await taskRootWithSetupRunner()
    const murcottDir = path.join(root, '.murcott-shell')
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'murcott-task-root-outside-'))
    tempDirs.push(outside)
    await fs.writeFile(path.join(outside, 'keep.txt'), 'outside')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await fs.symlink(outside, path.join(murcottDir, 'setup-runner-linked'), linkType)
    await fs.writeFile(path.join(murcottDir, 'notes.md'), 'mine')
    await fs.mkdir(path.join(murcottDir, 'setup-runner-x'))
    await fs.writeFile(path.join(murcottDir, 'setup-runner-x', 'keep.txt'), 'mine')
    await fs.appendFile(path.join(murcottDir, '.gitignore'), 'notes.md\n')

    await finalizeTaskFolderRootRemoval(await assertRealTaskFolderRoot(root), root, manifest)

    expect((await fs.readdir(murcottDir)).sort()).toEqual([
      '.gitignore',
      'notes.md',
      'setup-runner-linked',
      'setup-runner-x'
    ])
    expect(await fs.readFile(path.join(murcottDir, 'setup-runner-x', 'keep.txt'), 'utf-8')).toBe(
      'mine'
    )
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf-8')).toBe('outside')
  })
})
