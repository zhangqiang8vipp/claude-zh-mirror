/**
 * Pure parser for `claude --print --output-format stream-json --include-partial-messages`.
 * It turns the JSONL event stream into incremental workbench events and a final message shape.
 * Keeping this module free of child_process/fs makes every branch fixture-testable.
 */

export class ClaudeTurnParser {
  constructor({ messageId, now = () => Date.now() } = {}) {
    this.messageId = messageId || 'msg'
    this.now = now
    this.blocks = []
    this.tools = []
    this.indexMap = new Map()
    this.currentThinkingBlocks = []
    this.currentTextBlocks = []
    this.currentMessageBlockStart = 0
    this.sawStreamEvents = false
    this.sawText = false
    this.sessionId = null
    this.model = null
    this.usage = null
    this.modelUsage = null
    this.assistantUuid = null
    this.costUsd = null
    this.durationMs = null
    this.resultText = ''
    this.isError = false
    this.finished = false
    this.createdAt = this.now()
  }

  toolById(id) {
    return this.tools.find((tool) => tool.id === id) || null
  }

  ensureTextBlock(index) {
    let block = this.indexMap.get(index)
    if (block && block.type === 'text') return block
    block = { type: 'text', text: '' }
    this.blocks.push(block)
    this.indexMap.set(index, block)
    this.currentTextBlocks.push(block)
    return block
  }

  hasOtherNonEmptyText(block) {
    return this.blocks.some((item) => item !== block && item.type === 'text' && Boolean(item.text))
  }

  appendTextDelta(block, index, deltaText, events) {
    if (!deltaText) return
    const wasEmpty = !block.text
    const prefix = wasEmpty && this.hasOtherNonEmptyText(block) ? '\n\n' : ''
    block.text += deltaText
    this.sawText = true
    events.push({ type: 'assistant.delta', messageId: this.messageId, index, text: `${prefix}${deltaText}` })
  }

  ensureThinkingBlock(index) {
    let block = this.indexMap.get(index)
    if (block && block.type === 'thinking') return block
    block = { type: 'thinking', text: '' }
    this.blocks.push(block)
    this.indexMap.set(index, block)
    this.currentThinkingBlocks.push(block)
    return block
  }

  ensureTool(index, contentBlock = {}) {
    const existing = this.indexMap.get(index)
    if (existing && existing.type === 'tool_use') return existing
    const tool = {
      id: contentBlock.id || `tool_${index}_${this.now()}`,
      name: contentBlock.name || 'tool',
      input: contentBlock.input && typeof contentBlock.input === 'object' ? contentBlock.input : {},
      partialJson: '',
      status: 'running',
      result: null,
      isError: false,
    }
    this.tools.push(tool)
    const block = { type: 'tool_use', toolId: tool.id }
    this.blocks.push(block)
    this.indexMap.set(index, { ...contentBlock, type: 'tool_use', __tool: true, tool })
    return { ...contentBlock, type: 'tool_use', __tool: true, tool }
  }

  feed(obj) {
    if (!obj || typeof obj !== 'object' || this.finished) return []

    const events = []
    const topType = obj.type

    if (topType === 'system') {
      if (obj.session_id) this.sessionId = obj.session_id
      if (obj.model) this.model = obj.model
      if (obj.subtype === 'init') {
        events.push({
          type: 'claude.init',
          messageId: this.messageId,
          sessionId: this.sessionId,
          model: this.model,
          cwd: obj.cwd || null,
          capabilities: Array.isArray(obj.capabilities) ? obj.capabilities : [],
        })
      } else {
        const mapped = mapSystemMessage(obj)
        if (mapped) events.push({ ...mapped, messageId: this.messageId, sessionId: this.sessionId })
      }
      return events
    }

    if (topType === 'stream_event') {
      this.sawStreamEvents = true
      const ev = obj.event || {}
      const index = typeof ev.index === 'number' ? ev.index : 0

      if (ev.type === 'message_start') {
        this.indexMap = new Map()
        this.currentThinkingBlocks = []
        this.currentTextBlocks = []
        this.currentMessageBlockStart = this.blocks.length
        if (ev.message?.model) this.model = ev.message.model
        return events
      }

      if (ev.type === 'content_block_start') {
        const block = ev.content_block || {}
        if (block.type === 'text') {
          const created = this.ensureTextBlock(index)
          if (typeof block.text === 'string' && block.text) {
            this.appendTextDelta(created, index, block.text, events)
          }
        } else if (block.type === 'thinking') {
          this.ensureThinkingBlock(index)
        } else if (block.type === 'tool_use') {
          const mapped = this.ensureTool(index, block)
          events.push({ type: 'tool.started', messageId: this.messageId, tool: publicTool(mapped.tool) })
        }
        return events
      }

      if (ev.type === 'content_block_delta') {
        const delta = ev.delta || {}
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          const block = this.ensureTextBlock(index)
          this.appendTextDelta(block, index, delta.text, events)
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          const block = this.ensureThinkingBlock(index)
          if (delta.thinking) {
            block.text += delta.thinking
            events.push({ type: 'assistant.thinking', messageId: this.messageId, index, text: delta.thinking })
          }
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const mapped = this.indexMap.get(index)
          if (mapped?.__tool) {
            mapped.tool.partialJson += delta.partial_json
          }
        }
        return events
      }

      if (ev.type === 'content_block_stop') {
        const mapped = this.indexMap.get(index)
        if (mapped?.__tool) {
          const tool = mapped.tool
          if (tool.partialJson.trim()) {
            try {
              const parsed = JSON.parse(tool.partialJson)
              if (parsed && typeof parsed === 'object') tool.input = parsed
            } catch {
              // Keep the partial input visible instead of losing it.
              tool.input = { _raw: tool.partialJson }
            }
          }
          events.push({ type: 'tool.updated', messageId: this.messageId, tool: publicTool(tool) })
        }
        return events
      }

      return events
    }

    if (topType === 'assistant') {
      const message = obj.message || {}
      if (obj.session_id) this.sessionId = obj.session_id
      if (typeof obj.uuid === 'string' && obj.uuid) this.assistantUuid = obj.uuid
      if (message.model) this.model = message.model
      if (message.usage) this.usage = message.usage
      if (obj.error) {
        this.isError = true
        this.resultText = typeof obj.error === 'string' ? obj.error : obj.error?.message || 'Assistant error'
      }

      const content = Array.isArray(message.content) ? message.content : []
      if (!this.sawStreamEvents) {
        // Fallback path for CLI versions that omit partial stream events.
        for (const part of content) {
          if (part?.type === 'text' && typeof part.text === 'string') {
            const block = { type: 'text', text: part.text }
            this.blocks.push(block)
            this.sawText = true
            events.push({ type: 'assistant.delta', messageId: this.messageId, index: this.blocks.length - 1, text: part.text })
          } else if (part?.type === 'thinking' && typeof part.thinking === 'string') {
            this.blocks.push({ type: 'thinking', text: part.thinking })
            events.push({ type: 'assistant.thinking', messageId: this.messageId, text: part.thinking, replace: true })
          } else if (part?.type === 'tool_use') {
            const tool = {
              id: part.id || `tool_${this.tools.length}`,
              name: part.name || 'tool',
              input: part.input && typeof part.input === 'object' ? part.input : {},
              partialJson: '',
              status: 'running',
              result: null,
              isError: false,
            }
            this.tools.push(tool)
            this.blocks.push({ type: 'tool_use', toolId: tool.id })
            events.push({ type: 'tool.started', messageId: this.messageId, tool: publicTool(tool) })
          }
        }
      } else {
        // Full assistant messages carry authoritative tool inputs and complete thinking text.
        for (const part of content) {
          if (part?.type === 'tool_use' && part.id) {
            const tool = this.toolById(part.id)
            if (tool && part.input && typeof part.input === 'object') {
              tool.input = part.input
              events.push({ type: 'tool.updated', messageId: this.messageId, tool: publicTool(tool) })
            }
          }
        }
        const textParts = content.filter((part) => part?.type === 'text' && typeof part.text === 'string')
        textParts.forEach((part, index) => {
          const full = part.text
          let block = this.currentTextBlocks[index]
          if (!block) {
            block = { type: 'text', text: '' }
            this.blocks.push(block)
            this.currentTextBlocks[index] = block
          }
          const previous = block.text || ''
          if (full === previous) return
          if (full.startsWith(previous)) {
            this.appendTextDelta(block, this.blocks.indexOf(block), full.slice(previous.length), events)
          } else {
            block.text = full
            this.sawText = true
            events.push({ type: 'assistant.text', messageId: this.messageId, text: this.text() })
          }
        })
        const thinkingParts = content.filter((part) => part?.type === 'thinking' && typeof part.thinking === 'string' && part.thinking)
        thinkingParts.forEach((part, index) => {
          const full = part.thinking
          let block = this.currentThinkingBlocks[index]
          if (!block) {
            block = { type: 'thinking', text: '' }
            const insertAt = Math.min(this.blocks.length, Math.max(0, this.currentMessageBlockStart + index))
            this.blocks.splice(insertAt, 0, block)
            this.currentThinkingBlocks[index] = block
          }
          const previous = block.text || ''
          if (full === previous) return
          const blockIndex = this.blocks.indexOf(block)
          if (previous && full.startsWith(previous)) {
            block.text = full
            events.push({ type: 'assistant.thinking', messageId: this.messageId, index: blockIndex, text: full.slice(previous.length) })
          } else {
            block.text = full
            events.push({ type: 'assistant.thinking', messageId: this.messageId, index: blockIndex, text: full, replace: true })
          }
        })
      }
      return events
    }

    if (topType === 'user') {
      const content = Array.isArray(obj.message?.content) ? obj.message.content : []
      const resultMeta = obj.tool_use_result && typeof obj.tool_use_result === 'object' ? obj.tool_use_result : null
      for (const part of content) {
        if (part?.type !== 'tool_result') continue
        const tool = this.toolById(part.tool_use_id)
        if (!tool) continue
        tool.status = part.is_error ? 'error' : 'done'
        tool.isError = Boolean(part.is_error)
        tool.result = normalizeContent(part.content)
        const patchSource = Array.isArray(part.structuredPatch)
          ? part.structuredPatch
          : Array.isArray(resultMeta?.structuredPatch)
            ? resultMeta.structuredPatch
            : null
        if (patchSource) {
          const normalized = normalizeStructuredPatch(patchSource)
          if (normalized.length) tool.structuredPatch = normalized
        }
        const filePath = resultMeta?.filePath || part.filePath || tool.input?.file_path || tool.input?.path || null
        if (filePath && !tool.filePath) tool.filePath = String(filePath)
        events.push({ type: 'tool.completed', messageId: this.messageId, tool: publicTool(tool) })
      }
      return events
    }

    if (topType === 'tool_progress') {
      if (obj.session_id) this.sessionId = obj.session_id
      const tool = this.toolById(obj.tool_use_id)
      if (tool) {
        tool.progress = {
          elapsedSeconds: obj.elapsed_time_seconds ?? null,
          taskId: obj.task_id || null,
          subagentType: obj.subagent_type || null,
          description: obj.description || null,
        }
      }
      events.push({
        type: 'tool.progress',
        messageId: this.messageId,
        toolId: obj.tool_use_id || null,
        toolName: obj.tool_name || tool?.name || null,
        elapsedSeconds: obj.elapsed_time_seconds ?? null,
        taskId: obj.task_id || null,
        subagentType: obj.subagent_type || null,
        description: obj.description || null,
        tool: tool ? publicTool(tool) : null,
      })
      return events
    }

    if (topType === 'tool_use_summary') {
      if (obj.session_id) this.sessionId = obj.session_id
      events.push({
        type: 'tool.summary',
        messageId: this.messageId,
        summary: obj.summary || '',
        toolUseIds: Array.isArray(obj.preceding_tool_use_ids) ? obj.preceding_tool_use_ids : [],
      })
      return events
    }

    if (topType === 'rate_limit_event') {
      if (obj.session_id) this.sessionId = obj.session_id
      events.push({
        type: 'rate.limit',
        messageId: this.messageId,
        info: obj.rate_limit_info || null,
      })
      return events
    }

    if (topType === 'auth_status') {
      if (obj.session_id) this.sessionId = obj.session_id
      events.push({
        type: 'auth.status',
        messageId: this.messageId,
        isAuthenticating: Boolean(obj.isAuthenticating),
        output: Array.isArray(obj.output) ? obj.output : [],
        error: obj.error || null,
      })
      return events
    }

    if (topType === 'prompt_suggestion') {
      if (obj.session_id) this.sessionId = obj.session_id
      events.push({
        type: 'prompt.suggestion',
        messageId: this.messageId,
        suggestion: obj.suggestion || '',
      })
      return events
    }

    if (topType === 'conversation_reset') {
      if (obj.session_id) this.sessionId = obj.session_id
      events.push({
        type: 'conversation.reset',
        messageId: this.messageId,
        newConversationId: obj.new_conversation_id || null,
        reason: obj.reason || null,
      })
      return events
    }

    if (topType === 'result') {
      if (obj.session_id) this.sessionId = obj.session_id
      this.usage = obj.usage || this.usage
      this.modelUsage = obj.modelUsage || this.modelUsage
      this.costUsd = typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : null
      this.durationMs = typeof obj.duration_ms === 'number' ? obj.duration_ms : null
      this.isError = Boolean(obj.is_error) || (obj.subtype && obj.subtype !== 'success')
      if (typeof obj.result === 'string') this.resultText = obj.result
      if (types(obj).includes('error_during_execution')) this.isError = true
      events.push({
        type: 'result',
        messageId: this.messageId,
        sessionId: this.sessionId,
        subtype: obj.subtype || null,
        isError: this.isError,
        result: this.resultText,
        usage: this.usage,
        modelUsage: this.modelUsage,
        costUsd: this.costUsd,
        durationMs: this.durationMs,
        usageReport: obj.usage_report && typeof obj.usage_report === 'object' ? obj.usage_report : null,
        queuedTurnCount: typeof obj.queued_turn_count === 'number' ? obj.queued_turn_count : 0,
        userMessageUuid: typeof obj.user_message_uuid === 'string' ? obj.user_message_uuid : null,
        userMessageUuids: Array.isArray(obj.user_message_uuids) ? obj.user_message_uuids : [],
      })
      return events
    }

    // Preserve every additional official SDK message as a normalized telemetry event instead of dropping it.
    if (topType) {
      events.push({
        type: 'sdk.event',
        messageId: this.messageId,
        rawType: topType,
        subtype: obj.subtype || null,
        payload: obj,
      })
    }
    return events
  }

  finish({ exitCode = 0, stderr = '' } = {}) {
    if (this.finished) return []
    this.finished = true
    const events = []

    // If the CLI only emitted a result without assistant text, expose the result as a text block.
    if (!this.sawText && this.resultText) {
      const textBlock = this.blocks.find((block) => block.type === 'text')
      if (textBlock) {
        textBlock.text = this.resultText
      } else {
        this.blocks.push({ type: 'text', text: this.resultText })
      }
      this.sawText = true
      events.push({ type: 'assistant.delta', messageId: this.messageId, index: this.blocks.length - 1, text: this.resultText })
    }

    // Mark lingering tools as failed so the UI does not spin forever.
    for (const tool of this.tools) {
      if (tool.status === 'running') {
        tool.status = 'error'
        tool.isError = true
        tool.result = tool.result || 'Tool did not return a result.'
        events.push({ type: 'tool.completed', messageId: this.messageId, tool: publicTool(tool) })
      }
    }

    const message = this.toMessage({ exitCode, stderr })
    events.push({
      type: 'assistant.completed',
      messageId: this.messageId,
      message,
    })
    return events
  }

  text() {
    return this.blocks
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n\n')
      .trim()
  }

  toMessage({ exitCode = 0, stderr = '' } = {}) {
    const textEn = this.text()
    const failed = this.isError || exitCode !== 0 || (!this.sawText && !this.resultText)
    return {
      id: this.messageId,
      role: 'assistant',
      createdAt: this.createdAt,
      updatedAt: this.now(),
      status: failed ? 'error' : 'completed',
      textEn,
      textZh: null,
      translationStatus: 'pending',
      blocks: this.blocks.filter((block) => block.type !== 'thinking' || Boolean(block.text?.trim())),
      tools: this.tools.map(publicTool),
      usage: this.usage,
      modelUsage: this.modelUsage,
      costUsd: this.costUsd,
      durationMs: this.durationMs,
      error: failed
        ? this.isError
          ? this.resultText || stderrTail(stderr) || 'Claude Code reported an error.'
          : exitCode !== 0
            ? stderrTail(stderr) || `Claude Code exited with code ${exitCode}.`
            : 'Claude Code returned an empty response.'
        : null,
      claudeSessionId: this.sessionId,
      assistantUuid: this.assistantUuid,
    }
  }
}

function types(value) {
  return Array.isArray(value?.errors)
    ? value.errors.map((item) => (typeof item === 'string' ? item : item?.type || '')).filter(Boolean)
    : []
}

function mapSystemMessage(obj) {
  switch (obj.subtype) {
    case 'compact_boundary':
      return { type: 'compact.boundary', metadata: obj.compact_metadata || null }
    case 'status':
      return {
        type: 'sdk.status',
        status: obj.status || null,
        permissionMode: obj.permission_mode || obj.permissionMode || null,
        compactResult: obj.compact_result || null,
        compactError: obj.compact_error || null,
      }
    case 'task_started':
      return {
        type: 'task.started',
        task: {
          id: obj.task_id || null,
          runId: obj.run_id || null,
          toolUseId: obj.tool_use_id || null,
          description: obj.description || '',
          subagentType: obj.subagent_type || null,
          isBackgrounded: Boolean(obj.is_backgrounded),
          spawnDepth: obj.spawn_depth ?? null,
          parentTaskId: obj.parent_task_id || null,
        },
      }
    case 'task_updated':
      return {
        type: 'task.updated',
        taskId: obj.task_id || null,
        runId: obj.run_id || null,
        patch: obj.patch || {},
      }
    case 'task_progress':
      return {
        type: 'task.progress',
        taskId: obj.task_id || null,
        runId: obj.run_id || null,
        description: obj.description || '',
        subagentType: obj.subagent_type || null,
        usage: obj.usage || null,
        lastToolName: obj.last_tool_name || null,
        summary: obj.summary || null,
      }
    case 'task_notification':
      return {
        type: 'task.completed',
        taskId: obj.task_id || null,
        runId: obj.run_id || null,
        toolUseId: obj.tool_use_id || null,
        status: obj.status || 'completed',
        reason: obj.reason || null,
        taskType: obj.task_type || null,
        outputFile: obj.output_file || null,
        summary: obj.summary || '',
        usage: obj.usage || null,
      }
    case 'hook_started':
    case 'hook_progress':
    case 'hook_response':
      return {
        type: 'hook.event',
        stage: obj.subtype.replace(/^hook_/, ''),
        hookId: obj.hook_id || null,
        hookName: obj.hook_name || null,
        hookEvent: obj.hook_event || null,
        output: obj.output || '',
        stdout: obj.stdout || '',
        stderr: obj.stderr || '',
        exitCode: obj.exit_code ?? null,
        outcome: obj.outcome || null,
      }
    case 'files_persisted':
      return {
        type: 'files.persisted',
        files: Array.isArray(obj.files) ? obj.files : [],
        failed: Array.isArray(obj.failed) ? obj.failed : [],
        processedAt: obj.processed_at || null,
      }
    case 'permission_denied':
      return {
        type: 'permission.denied',
        toolName: obj.tool_name || null,
        toolUseId: obj.tool_use_id || null,
        agentId: obj.agent_id || null,
        decisionReasonType: obj.decision_reason_type || null,
        decisionReason: obj.decision_reason || null,
        message: obj.message || '',
      }
    case 'api_retry':
      return {
        type: 'api.retry',
        attempt: obj.attempt ?? null,
        maxRetries: obj.max_retries ?? null,
        retryDelayMs: obj.retry_delay_ms ?? null,
        errorStatus: obj.error_status ?? null,
        error: obj.error || null,
      }
    case 'control_request_progress':
      return {
        type: 'control.progress',
        requestId: obj.request_id || null,
        status: obj.status || 'started',
        attempt: obj.attempt ?? null,
        maxRetries: obj.max_retries ?? null,
        retryDelayMs: obj.retry_delay_ms ?? null,
        errorStatus: obj.error_status ?? null,
      }
    case 'plugin_install':
      return {
        type: 'plugin.install',
        status: obj.status || 'started',
        name: obj.name || null,
        error: obj.error || null,
      }
    case 'elicitation_complete':
      return {
        type: 'elicitation.complete',
        mcpServerName: obj.mcp_server_name || null,
        elicitationId: obj.elicitation_id || null,
      }
    case 'session_state_changed':
      return { type: 'session.state', state: obj.state || null }
    case 'background_tasks_changed':
      return { type: 'tasks.changed', tasks: Array.isArray(obj.tasks) ? obj.tasks : [] }
    case 'commands_changed':
      return { type: 'commands.changed', commands: Array.isArray(obj.commands) ? obj.commands : [] }
    case 'thinking_tokens':
      return {
        type: 'thinking.tokens',
        estimatedTokens: obj.estimated_tokens ?? null,
        delta: obj.estimated_tokens_delta ?? null,
      }
    case 'local_command_output':
      return { type: 'local.command_output', content: obj.content || '' }
    case 'session_writes_lost':
      return {
        type: 'session.writes_lost',
        errorCode: obj.error_code || null,
        lost: Array.isArray(obj.lost) ? obj.lost : [],
        transcriptSessionIds: Array.isArray(obj.transcript_session_ids) ? obj.transcript_session_ids : [],
      }
    case 'informational':
      return { type: 'sdk.informational', content: obj.content || '', level: obj.level || 'info' }
    case 'notification':
      return { type: 'sdk.notification', content: obj.content || obj.message || '', level: obj.level || 'info' }
    case 'model_refusal_fallback':
      return {
        type: 'model.refusal_fallback',
        direction: obj.direction || 'retry',
        scope: obj.scope || 'session',
        originalModel: obj.original_model || null,
        fallbackModel: obj.fallback_model || null,
      }
    case 'model_refusal_no_fallback':
      return {
        type: 'model.refusal_no_fallback',
        originalModel: obj.original_model || null,
        category: obj.api_refusal_category || null,
        explanation: obj.api_refusal_explanation || null,
        content: obj.content || '',
      }
    case 'memory_recall':
      return {
        type: 'memory.recall',
        mode: obj.mode || 'select',
        memories: Array.isArray(obj.memories) ? obj.memories : [],
      }
    case 'mirror_error':
      return {
        type: 'mirror.error',
        error: obj.error || '',
        key: obj.key || null,
      }
    case 'worker_shutting_down':
      return {
        type: 'worker.shutting_down',
        reason: obj.reason || null,
      }
    default:
      return obj.subtype
        ? { type: 'sdk.event', rawType: 'system', subtype: obj.subtype, payload: obj }
        : null
  }
}

export function normalizeStructuredPatch(raw) {
  if (!Array.isArray(raw)) return []
  const hunks = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const lines = Array.isArray(item.lines) ? item.lines.filter((line) => typeof line === 'string') : []
    if (!lines.length) continue
    hunks.push({
      oldStart: Number.isFinite(Number(item.oldStart)) ? Number(item.oldStart) : 0,
      oldLines: Number.isFinite(Number(item.oldLines)) ? Number(item.oldLines) : 0,
      newStart: Number.isFinite(Number(item.newStart)) ? Number(item.newStart) : 0,
      newLines: Number.isFinite(Number(item.newLines)) ? Number(item.newLines) : 0,
      lines,
    })
  }
  return hunks
}

export function publicTool(tool) {
  const { partialJson, ...rest } = tool
  return rest
}

export function normalizeContent(content) {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part?.type === 'text' && typeof part.text === 'string') return part.text
        if (part?.type === 'image') return '[image]'
        try {
          return JSON.stringify(part)
        } catch {
          return ''
        }
      })
      .join('\n')
  }
  if (typeof content === 'object' && typeof content.content === 'string') return content.content
  try {
    return JSON.stringify(content)
  } catch {
    return ''
  }
}

export function stderrTail(stderr, max = 600) {
  const text = String(stderr || '').trim()
  if (!text) return ''
  return text.length <= max ? text : `…${text.slice(-max)}`
}

export function parseJsonLine(line) {
  const trimmed = String(line || '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

export function splitJsonLines(buffer) {
  const lines = buffer.split(/\r?\n/)
  const rest = lines.pop() ?? ''
  return { lines, rest }
}