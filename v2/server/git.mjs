import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DEFAULT_DISTRO, isSafeCwd, normalizePosix } from './paths.mjs'

const execFileAsync = promisify(execFile)
const MAX_DIFF_BYTES = 260_000
const COMMIT_HASH_RE = /^[0-9a-f]{7,40}$/i
const BRANCH_NAME_RE = /^(?!-)(?!.*\.\.)(?!.*[@{~^:?*[\]\\ ])(?!.*\/\.|.*\.$)(?!.*\.lock$)[^\x00-\x20\x7f]+$/

function assertSafeCwd(rawPath) {
  const cwd = normalizePosix(rawPath)
  if (!cwd || !isSafeCwd(cwd)) {
    throw Object.assign(new Error('该目录不可用（系统虚拟目录或 Windows 挂载被禁止）'), { statusCode: 400 })
  }
  return cwd
}

function sanitizeRelFiles(rawFiles) {
  if (!Array.isArray(rawFiles)) return []
  const out = []
  for (const raw of rawFiles.slice(0, 200)) {
    const file = String(raw ?? '').trim()
    if (!file || file.includes('\0') || file.includes('\\') || file.startsWith('/') || /^[a-zA-Z]:/.test(file)) {
      throw Object.assign(new Error(`非法文件路径：${file}`), { statusCode: 400 })
    }
    if (file.split('/').some((seg) => seg === '..')) {
      throw Object.assign(new Error(`文件路径禁止包含 ..：${file}`), { statusCode: 400 })
    }
    out.push(file)
  }
  return out
}

function assertValidBranch(raw) {
  const name = String(raw ?? '').trim()
  if (!name || name.length > 160 || !BRANCH_NAME_RE.test(name)) {
    throw Object.assign(new Error(`非法分支名称：${name || '(空)'}`), { statusCode: 400 })
  }
  return name
}

function assertValidHash(raw) {
  const hash = String(raw ?? '').trim()
  if (!COMMIT_HASH_RE.test(hash)) {
    throw Object.assign(new Error('非法 commit 哈希'), { statusCode: 400 })
  }
  return hash
}

function parseNumstat(output) {
  let added = 0
  let removed = 0
  const byFile = new Map()
  for (const line of String(output || '').split(/\r?\n/)) {
    if (!line) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const a = parts[0] === '-' ? 0 : Number(parts[0]) || 0
    const d = parts[1] === '-' ? 0 : Number(parts[1]) || 0
    const file = parts.slice(2).join('\t')
    added += a
    removed += d
    const prev = byFile.get(file) || { added: 0, removed: 0 }
    byFile.set(file, { added: prev.added + a, removed: prev.removed + d })
  }
  return { added, removed, byFile }
}

function parsePorcelainV2(raw) {
  let branch = null
  let headSha = null
  let upstream = null
  let ahead = 0
  let behind = 0
  let detached = false
  const staged = []
  const unstaged = []
  const untracked = []
  const conflicted = []

  const tokens = String(raw || '').split('\0')
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i]
    if (!entry) continue
    if (entry.startsWith('# branch.oid ')) {
      const val = entry.slice('# branch.oid '.length).trim()
      headSha = val === '(initial)' ? null : val
    } else if (entry.startsWith('# branch.head ')) {
      const val = entry.slice('# branch.head '.length).trim()
      if (val === '(detached)') {
        detached = true
        branch = null
      } else {
        branch = val
      }
    } else if (entry.startsWith('# branch.upstream ')) {
      upstream = entry.slice('# branch.upstream '.length).trim()
    } else if (entry.startsWith('# branch.ab ')) {
      const m = entry.match(/\+(\d+)\s+-(\d+)/)
      if (m) {
        ahead = Number(m[1]) || 0
        behind = Number(m[2]) || 0
      }
    } else if (entry.startsWith('? ')) {
      untracked.push(entry.slice(2))
    } else if (entry.startsWith('u ')) {
      const parts = entry.split(' ')
      const file = parts.slice(10).join(' ')
      conflicted.push({ file, xy: parts[1] || 'UU' })
    } else if (entry.startsWith('1 ')) {
      const parts = entry.split(' ')
      const xy = parts[1] || '..'
      const file = parts.slice(8).join(' ')
      if (xy[0] && xy[0] !== '.') staged.push({ file, code: xy[0] })
      if (xy[1] && xy[1] !== '.') unstaged.push({ file, code: xy[1] })
    } else if (entry.startsWith('2 ')) {
      const parts = entry.split(' ')
      const xy = parts[1] || '..'
      const newPath = parts.slice(9).join(' ')
      const oldPath = tokens[i + 1] || ''
      i += 1
      if (xy[0] && xy[0] !== '.') staged.push({ file: newPath, origFile: oldPath, code: xy[0] })
      if (xy[1] && xy[1] !== '.') unstaged.push({ file: newPath, origFile: oldPath, code: xy[1] })
    }
  }

  return { branch, headSha, upstream, ahead, behind, detached, staged, unstaged, untracked, conflicted }
}

function truncateDiff(diff) {
  if (Buffer.byteLength(diff, 'utf8') <= MAX_DIFF_BYTES) return { diff, truncated: false }
  return {
    diff: Buffer.from(diff, 'utf8').subarray(0, MAX_DIFF_BYTES).toString('utf8'),
    truncated: true,
  }
}

export class WslGitService {
  constructor({ distro = DEFAULT_DISTRO } = {}) {
    this.distro = distro
  }

  setDistro(distro) {
    if (distro) this.distro = distro
  }

  async _run(cwd, args, { timeout = 15_000 } = {}) {
    try {
      const { stdout, stderr } = await execFileAsync(
        'wsl.exe',
        // 必须用 --exec 直连 execvp，避免 wsl.exe -- 把含括号、$() 的参数拼接进 /bin/bash -c
        ['-d', this.distro, '--exec', 'git', '-C', cwd, '--no-pager', ...args],
        {
          timeout,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
          env: {
            ...process.env,
            WSLENV: [process.env.WSLENV, 'GIT_TERMINAL_PROMPT:GIT_OPTIONAL_LOCKS:GIT_PAGER:LC_ALL']
              .filter(Boolean)
              .join(':'),
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            GIT_PAGER: 'cat',
            LC_ALL: 'C.UTF-8',
          },
        },
      )
      return { stdout, stderr }
    } catch (error) {
      if (error.code === 'ETIMEDOUT' || error.killed) {
        throw Object.assign(new Error('WSL git 命令执行超时'), { statusCode: 504 })
      }
      const stderr = String(error.stderr || error.message || '').trim()
      throw Object.assign(new Error(stderr || 'git 执行失败'), { statusCode: 400, gitStderr: stderr })
    }
  }

  async _toplevel(rawPath) {
    const cwd = assertSafeCwd(rawPath)
    try {
      const { stdout } = await this._run(cwd, ['rev-parse', '--show-toplevel'])
      const top = stdout.trim()
      if (!top || !isSafeCwd(top)) return { cwd, isRepo: false, toplevel: null }
      return { cwd, isRepo: true, toplevel: top }
    } catch (error) {
      if (/not a git repository/i.test(error.message)) {
        return { cwd, isRepo: false, toplevel: null }
      }
      throw error
    }
  }

  async _runShell(script, args, { timeout = 15_000 } = {}) {
    try {
      const { stdout, stderr } = await execFileAsync(
        'wsl.exe',
        ['-d', this.distro, '--exec', '/bin/sh', '-c', script, '_', ...args],
        {
          timeout,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
          env: {
            ...process.env,
            WSLENV: [process.env.WSLENV, 'GIT_TERMINAL_PROMPT:GIT_OPTIONAL_LOCKS:GIT_PAGER:LC_ALL']
              .filter(Boolean)
              .join(':'),
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            GIT_PAGER: 'cat',
            LC_ALL: 'C.UTF-8',
          },
        },
      )
      return { stdout, stderr }
    } catch (error) {
      if (error.code === 'ETIMEDOUT' || error.killed) {
        throw Object.assign(new Error('WSL git 命令执行超时'), { statusCode: 504 })
      }
      const stderr = String(error.stderr || error.message || '').trim()
      throw Object.assign(new Error(stderr || 'git 执行失败'), { statusCode: 400, gitStderr: stderr })
    }
  }

  async status(rawPath) {
    const cwd = assertSafeCwd(rawPath)
    // Run every read-only git probe in a single wsl.exe invocation; paths arrive as $1 so no interpolation occurs.
    const script = [
      'if ! top=$(git -C "$1" --no-pager rev-parse --show-toplevel 2>&1); then',
      '  case "$top" in',
      '    *"not a git repository"*) printf "NOT_REPO\\n"; exit 0 ;;',
      '    *) printf "%s\\n" "$top" >&2; exit 1 ;;',
      '  esac',
      'fi',
      'printf "%s\\n" "$top"',
      'printf "\\036__CZH_S1__\\036\\n"',
      'git -C "$top" --no-pager status --porcelain=v2 --branch --untracked-files=normal -z',
      'printf "\\036__CZH_S2__\\036\\n"',
      'git -C "$top" --no-pager diff --numstat 2>/dev/null || true',
      'printf "\\036__CZH_S3__\\036\\n"',
      'git -C "$top" --no-pager diff --cached --numstat 2>/dev/null || true',
      'printf "\\036__CZH_S4__\\036\\n"',
      'git -C "$top" --no-pager log -n 6 --format="%H%x1f%h%x1f%an%x1f%at%x1f%s%x1f%D" 2>/dev/null || true',
      'printf "\\036__CZH_S5__\\036\\n"',
      'git -C "$top" --no-pager stash list --format="%gd%x1f%s" 2>/dev/null || true',
      'printf "\\036__CZH_S6__\\036\\n"',
      'if git -C "$top" --no-pager rev-parse --verify --quiet MERGE_HEAD >/dev/null 2>&1; then',
      '  printf "merge"',
      'elif git -C "$top" --no-pager rev-parse --verify --quiet REBASE_HEAD >/dev/null 2>&1; then',
      '  printf "rebase"',
      'elif git -C "$top" --no-pager rev-parse --verify --quiet CHERRY_PICK_HEAD >/dev/null 2>&1; then',
      '  printf "cherry-pick"',
      'fi',
    ].join('\n')
    const { stdout } = await this._runShell(script, [cwd])
    const s1 = stdout.indexOf('\x1e__CZH_S1__\x1e\n')
    if (s1 < 0) {
      return {
        isRepo: false,
        cwd,
        toplevel: null,
        branch: null,
        detached: false,
        headSha: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        added: 0,
        removed: 0,
        recentCommits: [],
        stashes: [],
        inProgressOp: null,
      }
    }
    const top = stdout.slice(0, s1).trim()
    if (!top || !isSafeCwd(top)) {
      return {
        isRepo: false,
        cwd,
        toplevel: null,
        branch: null,
        detached: false,
        headSha: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        staged: [],
        unstaged: [],
        untracked: [],
        conflicted: [],
        added: 0,
        removed: 0,
        recentCommits: [],
        stashes: [],
        inProgressOp: null,
      }
    }
    const sliceSection = (from, startMarker, endMarker) => {
      const start = stdout.indexOf(startMarker, from)
      if (start < 0) return { text: '', next: from }
      const bodyStart = start + startMarker.length
      if (!endMarker) return { text: stdout.slice(bodyStart), next: stdout.length }
      const end = stdout.indexOf(endMarker, bodyStart)
      if (end < 0) return { text: stdout.slice(bodyStart), next: stdout.length }
      return { text: stdout.slice(bodyStart, end), next: end }
    }
    const sec1 = sliceSection(s1, '\x1e__CZH_S1__\x1e\n', '\x1e__CZH_S2__\x1e\n')
    const sec2 = sliceSection(sec1.next, '\x1e__CZH_S2__\x1e\n', '\x1e__CZH_S3__\x1e\n')
    const sec3 = sliceSection(sec2.next, '\x1e__CZH_S3__\x1e\n', '\x1e__CZH_S4__\x1e\n')
    const sec4 = sliceSection(sec3.next, '\x1e__CZH_S4__\x1e\n', '\x1e__CZH_S5__\x1e\n')
    const sec5 = sliceSection(sec4.next, '\x1e__CZH_S5__\x1e\n', '\x1e__CZH_S6__\x1e\n')
    const sec6 = sliceSection(sec5.next, '\x1e__CZH_S6__\x1e\n', null)

    const parsed = parsePorcelainV2(sec1.text)
    const uStat = parseNumstat(sec2.text)
    const sStat = parseNumstat(sec3.text)
    for (const item of parsed.unstaged) {
      const c = uStat.byFile.get(item.file)
      item.added = c?.added || 0
      item.removed = c?.removed || 0
    }
    for (const item of parsed.staged) {
      const c = sStat.byFile.get(item.file)
      item.added = c?.added || 0
      item.removed = c?.removed || 0
    }

    const recentCommits = sec4.text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, author, ts, subject, refs] = line.split('\x1f')
        return {
          hash,
          shortHash,
          author,
          timestamp: Number(ts) * 1000 || 0,
          subject,
          refs: refs ? refs.split(',').map((r) => r.trim()).filter(Boolean) : [],
        }
      })

    const stashes = sec5.text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [ref, message] = line.split('\x1f')
        return { ref, message: message || '' }
      })

    const opRaw = sec6.text.trim()
    const inProgressOp = opRaw === 'merge' || opRaw === 'rebase' || opRaw === 'cherry-pick' ? opRaw : null

    return {
      isRepo: true,
      cwd,
      toplevel: top,
      ...parsed,
      added: uStat.added + sStat.added,
      removed: uStat.removed + sStat.removed,
      recentCommits,
      stashes,
      inProgressOp,
    }
  }

  async init(rawPath) {
    const cwd = assertSafeCwd(rawPath)
    await this._run(cwd, ['init'])
    return this.status(cwd)
  }

  async stage(rawPath, { files = [], all = false } = {}) {
    const safeFiles = all ? [] : sanitizeRelFiles(files)
    if (!all && !safeFiles.length) throw Object.assign(new Error('未指定要暂存的文件'), { statusCode: 400 })
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    if (all) {
      await this._run(info.toplevel, ['add', '-A'])
    } else {
      await this._run(info.toplevel, ['add', '--', ...safeFiles])
    }
    return this.status(info.toplevel)
  }

  async unstage(rawPath, { files = [], all = false } = {}) {
    const safeFiles = all ? [] : sanitizeRelFiles(files)
    if (!all && !safeFiles.length) throw Object.assign(new Error('未指定要取消暂存的文件'), { statusCode: 400 })
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    if (all) {
      try {
        await this._run(info.toplevel, ['restore', '--staged', '.'])
      } catch {
        await this._run(info.toplevel, ['rm', '-r', '--cached', '--', '.'])
      }
    } else {
      try {
        await this._run(info.toplevel, ['restore', '--staged', '--', ...safeFiles])
      } catch {
        await this._run(info.toplevel, ['rm', '--cached', '--', ...safeFiles])
      }
    }
    return this.status(info.toplevel)
  }

  async discard(rawPath, { files = [], untracked = [] } = {}) {
    const safeFiles = sanitizeRelFiles(files)
    const safeUntracked = sanitizeRelFiles(untracked)
    if (!safeFiles.length && !safeUntracked.length) {
      throw Object.assign(new Error('未指定要丢弃的文件'), { statusCode: 400 })
    }
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    if (safeFiles.length) {
      await this._run(info.toplevel, ['restore', '--', ...safeFiles])
    }
    if (safeUntracked.length) {
      // With --untracked-files=normal, untracked directories arrive with a trailing slash.
      const untrackedDirs = safeUntracked.filter((item) => item.endsWith('/'))
      const untrackedFiles = safeUntracked.filter((item) => !item.endsWith('/'))
      if (untrackedFiles.length) {
        await this._run(info.toplevel, ['clean', '-f', '--', ...untrackedFiles])
      }
      if (untrackedDirs.length) {
        await this._run(info.toplevel, ['clean', '-fd', '--', ...untrackedDirs])
      }
    }
    return this.status(info.toplevel)
  }

  async commit(rawPath, { message = '', amend = false } = {}) {
    const msg = String(message ?? '').trim()
    if (!msg && !amend) throw Object.assign(new Error('提交信息不能为空'), { statusCode: 400 })
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    const args = ['commit']
    if (amend) args.push('--amend')
    if (msg) args.push('-m', msg)
    else args.push('--no-edit')
    const { stdout } = await this._run(info.toplevel, args)
    return { output: stdout.trim(), status: await this.status(info.toplevel) }
  }

  async branches(rawPath) {
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) return { isRepo: false, current: null, local: [], remote: [] }
    const [headOut, refOut] = await Promise.all([
      this._run(info.toplevel, ['branch', '--show-current']).catch(() => ({ stdout: '' })),
      this._run(info.toplevel, [
        'for-each-ref',
        '--sort=-committerdate',
        // git for-each-ref uses %NN hex escapes (not git log's %xNN).
        '--format=%(refname:short)%1f%(refname)%1f%(objectname:short)%1f%(upstream:short)%1f%(committerdate:unix)%1f%(subject)',
        'refs/heads',
        'refs/remotes',
      ]),
    ])
    const current = headOut.stdout.trim() || null
    const local = []
    const remote = []
    for (const line of refOut.stdout.split(/\r?\n/)) {
      if (!line) continue
      const [name, fullRef, shortHash, upstream, ts, subject] = line.split('\x1f')
      if (!name || name.endsWith('/HEAD')) continue
      const item = {
        name,
        shortHash,
        upstream: upstream || null,
        timestamp: Number(ts) * 1000 || 0,
        subject: subject || '',
        current: name === current,
      }
      if (fullRef.startsWith('refs/remotes/')) remote.push(item)
      else local.push(item)
    }
    return { isRepo: true, current, local, remote }
  }

  async checkout(rawPath, branch) {
    const name = assertValidBranch(branch)
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    await this._run(info.toplevel, ['checkout', name])
    return this.status(info.toplevel)
  }

  async createBranch(rawPath, { name, base = '', checkout = true } = {}) {
    const validName = assertValidBranch(name)
    let validBase = ''
    if (base && String(base).trim()) {
      const b = String(base).trim()
      validBase = COMMIT_HASH_RE.test(b) ? b : assertValidBranch(b)
    }
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    const args = checkout ? ['checkout', '-b', validName] : ['branch', validName]
    if (validBase) args.push(validBase)
    await this._run(info.toplevel, args)
    return this.status(info.toplevel)
  }

  async log(rawPath, { limit = 80, query = '', branch = '' } = {}) {
    const validBranch = branch && String(branch).trim() ? assertValidBranch(branch) : ''
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) return { isRepo: false, commits: [], currentBranch: null }
    const max = Math.max(10, Math.min(Number(limit) || 80, 250))
    const args = [
      'log',
      `-n${max}`,
      '--topo-order',
      '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%D',
    ]
    if (validBranch) {
      args.push(validBranch)
    } else {
      args.push('--all')
    }
    if (query && String(query).trim()) {
      args.push(`--grep=${String(query).trim()}`, '-i')
    }
    const [out, headOut] = await Promise.all([
      this._run(info.toplevel, args).catch(() => ({ stdout: '' })),
      this._run(info.toplevel, ['branch', '--show-current']).catch(() => ({ stdout: '' })),
    ])
    const commits = out.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, parentsRaw, author, email, dateIso, subject, refsRaw] = line.split('\x1f')
        const refs = refsRaw ? refsRaw.split(',').map((r) => r.trim()).filter(Boolean) : []
        return {
          hash,
          shortHash,
          parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
          author: author || '',
          email: email || '',
          date: dateIso || '',
          subject: subject || '',
          refs,
        }
      })
    return { isRepo: true, commits, currentBranch: headOut.stdout.trim() || null }
  }

  async commitDiff(rawPath, hash) {
    const validHash = assertValidHash(hash)
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    const [metaOut, diffOut] = await Promise.all([
      this._run(info.toplevel, ['show', '--no-patch', '--format=%H%x1f%an%x1f%aI%x1f%s', validHash]),
      this._run(info.toplevel, ['show', '--no-color', '--format=', validHash]),
    ])
    const [fullHash, author, date, subject] = metaOut.stdout.trim().split('\x1f')
    const { diff, truncated } = truncateDiff(diffOut.stdout)
    return { hash: fullHash || validHash, author: author || '', date: date || '', subject: subject || '', diff, truncated }
  }

  async fetch(rawPath) {
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    const { stdout, stderr } = await this._run(info.toplevel, ['fetch', '--all', '--prune'], { timeout: 30_000 })
    return { output: (stdout || stderr).trim(), status: await this.status(info.toplevel) }
  }

  async pull(rawPath) {
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    const { stdout, stderr } = await this._run(info.toplevel, ['pull', '--ff-only'], { timeout: 45_000 })
    return { output: (stdout || stderr).trim(), status: await this.status(info.toplevel) }
  }

  async push(rawPath, { setUpstream = false } = {}) {
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    const args = ['push']
    if (setUpstream) {
      const { stdout } = await this._run(info.toplevel, ['branch', '--show-current'])
      const branch = stdout.trim()
      if (!branch) throw Object.assign(new Error('当前处于 detached HEAD，请先切到具名分支'), { statusCode: 400 })
      args.push('-u', 'origin', branch)
    }
    const { stdout, stderr } = await this._run(info.toplevel, args, { timeout: 45_000 })
    return { output: (stdout || stderr).trim(), status: await this.status(info.toplevel) }
  }

  async stash(rawPath, { action = 'list', message = '' } = {}) {
    const info = await this._toplevel(rawPath)
    if (!info.isRepo) throw Object.assign(new Error('当前目录不是 Git 仓库'), { statusCode: 400 })
    if (action === 'push') {
      const args = ['stash', 'push', '-u']
      if (String(message || '').trim()) args.push('-m', String(message).trim())
      const { stdout } = await this._run(info.toplevel, args)
      return { output: stdout.trim(), status: await this.status(info.toplevel) }
    }
    if (action === 'pop') {
      const { stdout } = await this._run(info.toplevel, ['stash', 'pop'])
      return { output: stdout.trim(), status: await this.status(info.toplevel) }
    }
    const { stdout } = await this._run(info.toplevel, ['stash', 'list', '--format=%gd%x1f%s'])
    const stashes = stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [ref, msg] = line.split('\x1f')
        return { ref, message: msg || '' }
      })
    return { stashes, status: await this.status(info.toplevel) }
  }
}
