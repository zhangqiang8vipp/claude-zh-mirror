import readline from 'node:readline'
import * as sdk from '@anthropic-ai/claude-agent-sdk'

/**
 * Isolated worker for official SDK session storage helpers. The parent injects CLAUDE_CONFIG_DIR
 * pointing at the WSL distro's ~/.claude so these exports operate on the real WSL sessions without
 * mutating the server process environment.
 */
const handlers = {
  listSessions: (p = {}) => sdk.listSessions(p),
  getSessionInfo: (p = {}) => sdk.getSessionInfo(p.sessionId, p.options),
  getSessionMessages: (p = {}) => sdk.getSessionMessages(p.sessionId, p.options),
  forkSession: (p = {}) => sdk.forkSession(p.sessionId, p.options),
  deleteSession: (p = {}) => sdk.deleteSession(p.sessionId, p.options),
  renameSession: (p = {}) => sdk.renameSession(p.sessionId, p.title, p.options),
  archiveSession: (p = {}) => sdk.archiveSession(p.sessionId, p.options),
  unarchiveSession: (p = {}) => sdk.unarchiveSession(p.sessionId, p.options),
  tagSession: (p = {}) => sdk.tagSession(p.sessionId, p.tag, p.options),
  listSubagents: (p = {}) => sdk.listSubagents(p.sessionId, p.options),
  getSubagentMessages: (p = {}) => sdk.getSubagentMessages(p.sessionId, p.agentId, p.options),
  resolveSettings: async (p = {}) => {
    const resolved = await sdk.resolveSettings(p.options)
    const filtered = typeof sdk.filterEscalatingDefaultMode === 'function'
      ? sdk.filterEscalatingDefaultMode(resolved)
      : null
    return { resolved, filtered }
  },
  matchDeniedModels: (p = {}) => sdk.matchDeniedModels(p.models || [], p.deniedModels),
  readUsageStats: (p = {}) => sdk.readUsageStats(p.options),
}

function write(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  if (!line.trim()) return
  let request
  try {
    request = JSON.parse(line)
  } catch (error) {
    write({ id: null, ok: false, error: `Invalid worker request: ${error.message}` })
    return
  }
  const handler = handlers[request.method]
  if (!handler) {
    write({ id: request.id, ok: false, error: `Unsupported session method: ${request.method}` })
    return
  }
  try {
    const result = await handler(request.params || {})
    write({ id: request.id, ok: true, result: result === undefined ? null : result })
  } catch (error) {
    write({ id: request.id, ok: false, error: error?.message || String(error) })
  }
})