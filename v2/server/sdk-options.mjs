/**
 * Validation and pass-through helpers for the official @anthropic-ai/claude-agent-sdk options.
 * Core turn options (prompt, model, effort, permissionMode, resume/sessionId, abortController,
 * stderr, spawnClaudeCodeProcess, canUseTool) are owned by ClaudeSdkBridge and cannot be overridden
 * from stored JSON settings.
 */

export const SDK_CONTROL_DEFAULTS = {
  interactivePermissions: true,
  observeHooks: false,
}

export const SDK_PROTECTED_OPTION_KEYS = new Set([
  'abortController',
  'stderr',
  'spawnClaudeCodeProcess',
  'includePartialMessages',
  'model',
  'effort',
  'permissionMode',
  'allowDangerouslySkipPermissions',
  'resume',
  'sessionId',
  'resumeSessionAt',
  'resumeDropsTurn',
  'cwd',
  'pathToClaudeCodeExecutable',
  'executable',
  'executableArgs',
  'canUseTool',
  'hooks',
  'env',
  'mcp_server',
  'retry',
])

const BOOLEAN_KEYS = new Set([
  'interactivePermissions',
  'observeHooks',
  'enableFileCheckpointing',
  'forkSession',
  'persistSession',
  'forwardSubagentText',
  'verbatimPrompts',
  'promptSuggestions',
  'agentProgressSummaries',
  'includeHookEvents',
  'debug',
  'strictMcpConfig',
  'askWhenAutoModeCannotCheck',
  'perTaskStopAffordance',
  'continue',
])

const STRING_KEYS = new Set([
  'projectConfigRoot',
  'agent',
  'fallbackModel',
  'debugFile',
  'planModeInstructions',
  'permissionPromptToolName',
  'resumeSessionAt',
  'resumeDropsTurn',
  'settings',
  'systemPrompt',
])

const STRING_ARRAY_KEYS = new Set([
  'additionalDirectories',
  'allowedTools',
  'disallowedTools',
  'betas',
  'settingSources',
])

const OBJECT_KEYS = new Set([
  'agents',
  'toolAliases',
  'taskBudget',
  'thinking',
  'mcpServers',
  'sandbox',
  'settings',
  'managedSettings',
  'outputFormat',
  'systemPrompt',
  'toolConfig',
  'sessionStore',
  'sessionStoreFlush',
])

const NUMBER_KEYS = new Set(['maxTurns', 'maxBudgetUsd', 'maxThinkingTokens', 'loadTimeoutMs'])
const ARRAY_KEYS = new Set(['plugins', 'tools'])
const BLOCKED_EXTRA_ARG_KEYS = new Set([
  'cwd',
  'model',
  'effort',
  'permission-mode',
  'resume',
  'session-id',
  'dangerously-skip-permissions',
  'allow-dangerously-skip-permissions',
  'print',
  'input-format',
  'output-format',
  'include-partial-messages',
])
const EXTRA_ARG_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

export const HOOK_OBSERVER_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'UserPromptSubmit',
  'SessionStart',
  'SessionEnd',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'PermissionRequest',
  'PermissionDenied',
  'TaskCreated',
  'TaskCompleted',
  'Elicitation',
  'ElicitationResult',
]

const MAX_SDK_OPTIONS_BYTES = 512 * 1024

export function normalizeSdkOptions(input, { strict = true } = {}) {
  const result = { ...SDK_CONTROL_DEFAULTS }
  if (input == null) return result
  if (typeof input !== 'object' || Array.isArray(input)) {
    if (strict) throw new Error('sdk must be a JSON object')
    return result
  }
  let clone
  try {
    const serialized = JSON.stringify(input)
    if (serialized.length > MAX_SDK_OPTIONS_BYTES) {
      if (strict) throw new Error(`sdk options are too large (max ${MAX_SDK_OPTIONS_BYTES} bytes)`)
      return result
    }
    clone = JSON.parse(serialized)
  } catch (error) {
    if (strict) throw new Error(`sdk options must be JSON-serializable: ${error.message}`)
    return result
  }

  for (const [key, value] of Object.entries(clone)) {
    if (value === undefined) continue
    const fail = (message) => {
      if (strict) throw new Error(`sdk.${key}: ${message}`)
    }
    if (SDK_PROTECTED_OPTION_KEYS.has(key)) {
      fail('this option is managed by the workbench and cannot be overridden')
      continue
    }
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') {
        fail('must be a boolean')
        continue
      }
      result[key] = value
      continue
    }
    if (NUMBER_KEYS.has(key)) {
      if (value === null && key === 'maxThinkingTokens') {
        result[key] = null
        continue
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        fail('must be a finite number or null')
        continue
      }
      if (key === 'maxTurns' && (!Number.isInteger(value) || value < 1)) {
        fail('must be an integer >= 1')
        continue
      }
      if (key === 'maxThinkingTokens' && (!Number.isInteger(value) || value < 0)) {
        fail('must be an integer >= 0 or null')
        continue
      }
      if (key === 'maxBudgetUsd' && value < 0) {
        fail('must be >= 0')
        continue
      }
      if (key === 'loadTimeoutMs' && value < 0) {
        fail('must be >= 0')
        continue
      }
      result[key] = value
      continue
    }
    if (STRING_KEYS.has(key)) {
      if (typeof value === 'string') {
        result[key] = value
        continue
      }
      if ((key === 'settings' || key === 'systemPrompt') && (Array.isArray(value) || (value && typeof value === 'object'))) {
        result[key] = value
        continue
      }
      fail('must be a string')
      continue
    }
    if (STRING_ARRAY_KEYS.has(key)) {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        fail('must be an array of strings')
        continue
      }
      result[key] = value
      continue
    }
    if (key === 'skills') {
      if (value === 'all' || (Array.isArray(value) && value.every((item) => typeof item === 'string'))) {
        result[key] = value
      } else {
        fail('must be "all" or an array of strings')
      }
      continue
    }
    if (key === 'extraArgs') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail('must be a JSON object mapping CLI flag names to strings or null')
        continue
      }
      const cleaned = {}
      let invalid = false
      for (const [flag, flagVal] of Object.entries(value)) {
        if (!EXTRA_ARG_KEY_RE.test(flag)) {
          fail(`invalid CLI flag name "${flag}"`)
          invalid = true
          break
        }
        if (BLOCKED_EXTRA_ARG_KEYS.has(flag.toLowerCase())) {
          fail(`CLI flag "${flag}" is managed by the workbench and cannot be overridden`)
          invalid = true
          break
        }
        if (flagVal !== null && (typeof flagVal !== 'string' || flagVal.includes('\0'))) {
          fail(`value for "${flag}" must be a string without NUL bytes or null`)
          invalid = true
          break
        }
        cleaned[flag] = flagVal
      }
      if (!invalid) result[key] = cleaned
      continue
    }
    if (OBJECT_KEYS.has(key)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail('must be a JSON object')
        continue
      }
      result[key] = value
      continue
    }
    if (key === 'tools') {
      const preset = value && typeof value === 'object' && !Array.isArray(value) && value.type === 'preset' && value.preset === 'claude_code'
      if (!Array.isArray(value) && !preset) {
        fail('must be an array of tool names or { type: "preset", preset: "claude_code" }')
        continue
      }
      result[key] = value
      continue
    }
    if (ARRAY_KEYS.has(key)) {
      if (!Array.isArray(value)) {
        fail('must be an array')
        continue
      }
      result[key] = value
      continue
    }
    if (key === 'mcpServersDelivery' || key === 'pluginDelivery' || key === 'settingsDelivery') {
      if (!['argv', 'initialize'].includes(value)) {
        fail('must be "argv" or "initialize"')
        continue
      }
      result[key] = value
      continue
    }
    if (key === 'permissionPrompts') {
      if (!['host', 'none'].includes(value)) {
        fail('must be "host" or "none"')
        continue
      }
      result[key] = value
      continue
    }
    // Preserve unrecognized JSON-safe keys so newer official SDK options keep working.
    result[key] = value
  }
  return result
}

/**
 * Split stored sdk settings into SDK Options extras and workbench control flags.
 */
export function buildSdkQueryExtras(sdkOptions, { onHook } = {}) {
  const normalized = normalizeSdkOptions(sdkOptions, { strict: false })
  const { interactivePermissions, observeHooks, ...extras } = normalized
  if (observeHooks && typeof onHook === 'function') {
    extras.includeHookEvents = true
    extras.hooks = { ...(extras.hooks || {}), ...buildObserverHooks(onHook) }
  }
  return { extras, interactivePermissions: interactivePermissions !== false, observeHooks: Boolean(observeHooks) }
}

export function buildObserverHooks(onHook, events = HOOK_OBSERVER_EVENTS) {
  const hooks = {}
  const callback = async (input, toolUseID) => {
    try {
      onHook({ input: input || {}, toolUseID: toolUseID || null })
    } catch {
      // Observers must never break the CLI turn.
    }
    return { continue: true }
  }
  for (const event of events) {
    hooks[event] = [{ hooks: [callback] }]
  }
  return hooks
}