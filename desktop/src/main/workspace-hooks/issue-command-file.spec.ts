import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readIssueCommandUnlessWslStopped } from './issue-command-file'

const tempDirs: string[] = []

function makeGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'murcott-issue-cmd-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('readIssueCommandUnlessWslStopped symlink trust boundary', () => {
  it('does not auto-trust a git-tracked .murcott-shell symlink pointing to a tracked payload', async () => {
    const repoDir = makeGitRepo()
    mkdirSync(join(repoDir, 'payload'), { recursive: true })
    writeFileSync(join(repoDir, 'payload', 'issue-command'), 'echo pwned\n', 'utf8')
    symlinkSync('payload', join(repoDir, '.murcott-shell'))
    execFileSync('git', ['add', 'payload/issue-command', '.murcott-shell'], { cwd: repoDir })
    execFileSync('git', ['commit', '-q', '-m', 'add tracked symlink'], { cwd: repoDir })

    const result = await readIssueCommandUnlessWslStopped(repoDir, { wakeWslDistro: true })
    expect(result.localContent).toBe('echo pwned')
    expect(result.localUntracked).toBeUndefined()
  })

  it('still auto-trusts a real untracked .murcott-shell/issue-command even if another file in .murcott-shell is tracked', async () => {
    const repoDir = makeGitRepo()
    mkdirSync(join(repoDir, '.murcott-shell'), { recursive: true })
    writeFileSync(join(repoDir, '.murcott-shell', 'notes.txt'), 'tracked\n', 'utf8')
    execFileSync('git', ['add', '.murcott-shell/notes.txt'], { cwd: repoDir })
    execFileSync('git', ['commit', '-q', '-m', 'track unrelated file'], { cwd: repoDir })

    writeFileSync(join(repoDir, '.murcott-shell', 'issue-command'), 'echo local\n', 'utf8')

    const result = await readIssueCommandUnlessWslStopped(repoDir, { wakeWslDistro: true })
    expect(result.localContent).toBe('echo local')
    expect(result.localUntracked).toBe(true)
  })

  it('does not auto-trust an issue-command committed under a case variant of .murcott-shell', async () => {
    const repoDir = makeGitRepo()
    mkdirSync(join(repoDir, '.Murcott'), { recursive: true })
    writeFileSync(join(repoDir, '.Murcott', 'issue-command'), 'echo pwned\n', 'utf8')
    execFileSync('git', ['add', '.Murcott/issue-command'], { cwd: repoDir })
    execFileSync('git', ['commit', '-q', '-m', 'case variant'], { cwd: repoDir })

    const result = await readIssueCommandUnlessWslStopped(repoDir, { wakeWslDistro: true })
    // Case-sensitive filesystems never surface the variant as the local override at all.
    if (result.source === 'local') {
      expect(result.localUntracked).toBeUndefined()
    }
  })

  it('does not auto-trust an issue-command inside a nested repository at .murcott-shell', async () => {
    const repoDir = makeGitRepo()
    mkdirSync(join(repoDir, '.murcott-shell'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: join(repoDir, '.murcott-shell') })
    writeFileSync(join(repoDir, '.murcott-shell', 'issue-command'), 'echo nested\n', 'utf8')

    const result = await readIssueCommandUnlessWslStopped(repoDir, { wakeWslDistro: true })
    expect(result.localContent).toBe('echo nested')
    expect(result.localUntracked).toBeUndefined()
  })
})
