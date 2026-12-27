import { execFile, spawn } from 'node:child_process'
import readline from 'node:readline'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const PY_RUNNER = `
import json, os, subprocess, sys

BASE_ENV = dict(os.environ)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = None
    try:
        req = json.loads(line)
        rid = req.get("id")
        argv = req.get("argv") or []
        cwd = req.get("cwd") or "/home/claude"
        extra_env = req.get("env") or {}
        timeout = max(0.5, float(req.get("timeoutMs") or 15000) / 1000.0)
        max_bytes = int(req.get("maxBytes") or (4 * 1024 * 1024))
        env = BASE_ENV.copy()
        for k, v in extra_env.items():
            env[str(k)] = str(v)
        proc = subprocess.run(
            argv,
            cwd=cwd,
            env=env,
            capture_output=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
        out = proc.stdout[:max_bytes].decode("utf-8", errors="replace")
        err = proc.stderr[:262144].decode("utf-8", errors="replace")
        sys.stdout.write(json.dumps({
            "id": rid,
            "code": proc.returncode,
            "stdout": out,
            "stderr": err,
            "timedOut": False,
        }) + "\\n")
        sys.stdout.flush()
    except subprocess.TimeoutExpired:
        sys.stdout.write(json.dumps({
            "id": req.get("id") if isinstance(req, dict) else None,
            "code": -1,
            "stdout": "",
            "stderr": "timeout",
            "timedOut": True,
        }) + "\\n")
        sys.stdout.flush()
    except Exception as exc:
        sys.stdout.write(json.dumps({
            "id": req.get("id") if isinstance(req, dict) else None,
            "code": -2,
            "stdout": "",
            "stderr": str(exc),
            "timedOut": False,
        }) + "\\n")
        sys.stdout.flush()
`.trim()

const runners = new Map()
let nextReqId = 1

function killRunnerEntry(entry) {
  if (!entry || entry.closed) return
  entry.closed = true
  try {
    entry.rl?.close()
  } catch { /* ignore */ }
  try {
    entry.child?.stdin?.end()
  } catch { /* ignore */ }
  try {
    entry.child?.kill()
  } catch { /* ignore */ }
  for (const [, waiter] of entry.pending) {
    clearTimeout(waiter.timer)
    waiter.reject(Object.assign(new Error('WSL runner closed'), { runnerBroken: true }))
  }
  entry.pending.clear()
}

function setEntryRef(entry, active) {
  const fn = active ? 'ref' : 'unref'
  try { entry.child?.[fn]?.() } catch { /* ignore */ }
  try { entry.child?.stdin?.[fn]?.() } catch { /* ignore */ }
  try { entry.child?.stdout?.[fn]?.() } catch { /* ignore */ }
  try { entry.child?.stderr?.[fn]?.() } catch { /* ignore */ }
}

function getOrSpawnRunner(distro) {
  const key = String(distro || '').trim().toLowerCase()
  const existing = runners.get(key)
  if (existing && !existing.closed && existing.child.exitCode == null && !existing.child.killed) {
    return existing
  }
  const child = spawn('wsl.exe', ['-d', distro, '--exec', 'python3', '-u', '-c', PY_RUNNER], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
  const entry = { key, distro, child, rl, pending: new Map(), closed: false }
  runners.set(key, entry)
  setEntryRef(entry, false)

  rl.on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const waiter = entry.pending.get(msg.id)
    if (!waiter) return
    entry.pending.delete(msg.id)
    if (entry.pending.size === 0) setEntryRef(entry, false)
    clearTimeout(waiter.timer)
    waiter.resolve(msg)
  })

  const cleanup = () => {
    if (runners.get(key) === entry) runners.delete(key)
    killRunnerEntry(entry)
  }
  child.once('error', cleanup)
  child.once('exit', cleanup)
  child.stderr?.resume()
  return entry
}

/**
 * Terminate one distro's resident WSL command runner (or all runners when omitted).
 * Always call before `wsl.exe --terminate <distro>` and during server shutdown.
 */
export function disposeWslRunner(distro) {
  if (distro) {
    const key = String(distro).trim().toLowerCase()
    const entry = runners.get(key)
    if (entry) {
      runners.delete(key)
      killRunnerEntry(entry)
    }
    return
  }
  for (const [key, entry] of runners.entries()) {
    runners.delete(key)
    killRunnerEntry(entry)
  }
}

process.once('exit', () => disposeWslRunner())

async function execFallback({ distro, argv, cwd, env, timeoutMs, maxBytes }) {
  const keys = Object.keys(env || {})
  const wslEnv = [process.env.WSLENV, ...keys].filter(Boolean).join(':')
  try {
    const { stdout, stderr } = await execFileAsync(
      'wsl.exe',
      ['-d', distro, '--cd', cwd || '/home/claude', '--exec', ...argv],
      {
        timeout: timeoutMs,
        maxBuffer: maxBytes,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, ...(wslEnv ? { WSLENV: wslEnv } : {}), ...env },
      },
    )
    return { code: 0, stdout: String(stdout || ''), stderr: String(stderr || ''), timedOut: false }
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || error.killed) {
      return { code: -1, stdout: '', stderr: 'timeout', timedOut: true }
    }
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || error.message || ''),
      timedOut: false,
    }
  }
}

/**
 * Execute a non-interactive argv array inside WSL without paying the ~90ms wsl.exe cold spawn cost
 * on every call. Uses a lazy resident python3 worker (shell=False) and falls back cleanly on error.
 */
export async function runInWslRunner({
  distro,
  argv,
  cwd = '/home/claude',
  env = {},
  timeoutMs = 15_000,
  maxBytes = 4 * 1024 * 1024,
}) {
  if (process.platform !== 'win32') {
    return execFallback({ distro, argv, cwd, env, timeoutMs, maxBytes })
  }
  const id = nextReqId++
  try {
    const entry = getOrSpawnRunner(distro)
    const msg = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id)
        if (runners.get(entry.key) === entry) runners.delete(entry.key)
        killRunnerEntry(entry)
        resolve({ id, code: -1, stdout: '', stderr: 'timeout', timedOut: true })
      }, timeoutMs + 2_000)
      entry.pending.set(id, { resolve, reject, timer })
      setEntryRef(entry, true)
      const payload = JSON.stringify({ id, argv, cwd, env, timeoutMs, maxBytes }) + '\n'
      entry.child.stdin.write(payload, 'utf8', (err) => {
        if (err) {
          entry.pending.delete(id)
          if (entry.pending.size === 0) setEntryRef(entry, false)
          clearTimeout(timer)
          reject(Object.assign(err, { runnerBroken: true }))
        }
      })
    })
    return msg
  } catch {
    return execFallback({ distro, argv, cwd, env, timeoutMs, maxBytes })
  }
}
