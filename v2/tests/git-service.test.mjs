import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { WslGitService } from '../server/git.mjs'

const execFileAsync = promisify(execFile)

test('WslGitService rejects unsafe paths, branch names, and commit hashes before touching git', async () => {
  const svc = new WslGitService()
  await assert.rejects(() => svc.status('/mnt/c/Windows'), /禁止|不可用/)
  await assert.rejects(() => svc.status('/home/claude/../etc'), /禁止|不可用/)
  await assert.rejects(() => svc.checkout('/home/claude/projects', '--force'), /非法分支/)
  await assert.rejects(() => svc.createBranch('/home/claude/projects', { name: 'a..b' }), /非法分支/)
  await assert.rejects(() => svc.commitDiff('/home/claude/projects', 'not-a-hash!'), /非法 commit/)
  await assert.rejects(() => svc.stage('/home/claude/projects', { files: ['../escape.txt'] }), /\.\./)
})

test('WslGitService runs full init/stage/unstage/commit/branch/log/diff/stash lifecycle inside WSL /tmp', async (t) => {
  let repo = ''
  try {
    const { stdout } = await execFileAsync('wsl.exe', ['-d', 'claude', '--', 'mktemp', '-d', '/tmp/claude-zh-git-XXXXXX'], {
      windowsHide: true,
      encoding: 'utf8',
    })
    repo = stdout.trim()
  } catch {
    t.skip('WSL distro claude unavailable')
    return
  }

  const svc = new WslGitService({ distro: 'claude' })
  try {
    const before = await svc.status(repo)
    assert.equal(before.isRepo, false)

    await svc.init(repo)
    await execFileAsync('wsl.exe', ['-d', 'claude', '--', 'git', '-C', repo, 'config', 'user.name', 'Test'], { windowsHide: true })
    await execFileAsync('wsl.exe', ['-d', 'claude', '--', 'git', '-C', repo, 'config', 'user.email', 'test@example.invalid'], { windowsHide: true })
    await execFileAsync('wsl.exe', ['-d', 'claude', '--', 'bash', '-lc', `printf "hello\\n" > "${repo}/a.txt"`], { windowsHide: true })

    const untracked = await svc.status(repo)
    assert.equal(untracked.isRepo, true)
    assert.deepEqual(untracked.untracked, ['a.txt'])

    const staged = await svc.stage(repo, { files: ['a.txt'] })
    assert.equal(staged.staged.length, 1)

    const unstaged = await svc.unstage(repo, { files: ['a.txt'] })
    assert.equal(unstaged.staged.length, 0)
    assert.deepEqual(unstaged.untracked, ['a.txt'])

    await svc.stage(repo, { all: true })
    const shellProbe = `${repo}/pwned-by-shell`
    const c1 = await svc.commit(repo, { message: `initial commit (literal) $(touch ${shellProbe})` })
    assert.equal(c1.status.staged.length, 0)
    assert.equal(c1.status.recentCommits.length, 1)
    assert.equal(c1.status.recentCommits[0].subject, `initial commit (literal) $(touch ${shellProbe})`)
    const { stdout: existsOut } = await execFileAsync('wsl.exe', ['-d', 'claude', '--exec', 'test', '!', '-e', shellProbe], {
      windowsHide: true,
      encoding: 'utf8',
    })
    assert.equal(existsOut, '')

    await execFileAsync('wsl.exe', ['-d', 'claude', '--', 'bash', '-lc', `printf "world\\n" >> "${repo}/a.txt"`], { windowsHide: true })
    const dirty = await svc.status(repo)
    assert.equal(dirty.unstaged.length, 1)
    assert.equal(dirty.added, 1)

    const stashed = await svc.stash(repo, { action: 'push', message: 'wip' })
    assert.equal(stashed.status.unstaged.length, 0)
    assert.equal(stashed.status.stashes.length, 1)

    const popped = await svc.stash(repo, { action: 'pop' })
    assert.equal(popped.status.unstaged.length, 1)

    await svc.discard(repo, { files: ['a.txt'] })
    const clean = await svc.status(repo)
    assert.equal(clean.unstaged.length, 0)

    await svc.createBranch(repo, { name: 'feat/demo', checkout: true })
    const branches = await svc.branches(repo)
    assert.equal(branches.current, 'feat/demo')
    const demoBranch = branches.local.find((b) => b.name === 'feat/demo')
    assert.ok(demoBranch)
    assert.equal(demoBranch.current, true)
    assert.match(demoBranch.shortHash, /^[0-9a-f]{7,}$/i)
    assert.equal(demoBranch.subject, `initial commit (literal) $(touch ${shellProbe})`)

    const logRes = await svc.log(repo, { limit: 10 })
    assert.equal(logRes.commits.length, 1)
    assert.equal(logRes.commits[0].subject, `initial commit (literal) $(touch ${shellProbe})`)

    const diffRes = await svc.commitDiff(repo, logRes.commits[0].hash)
    assert.match(diffRes.diff, /\+hello/)
  } finally {
    if (repo) {
      await execFileAsync('wsl.exe', ['-d', 'claude', '--', 'rm', '-rf', repo], { windowsHide: true }).catch(() => {})
    }
  }
})
