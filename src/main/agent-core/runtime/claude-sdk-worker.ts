import { basename, isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { spawnClaudeProcess, spawnOwnLoginClaudeProcess } from './claude-process-launch'
import type {
  ClaudeCanUseToolDecision,
  ClaudeControlMethod,
  ClaudeForkBranchPoint,
  ClaudePreToolUseInput,
  ClaudePreToolUseOutput,
  ClaudeQueryStartOptions,
  ClaudeSdkMessage,
  ClaudeSpawnedProcess,
  ClaudeSpawnOptions,
  ClaudeUserMessage,
  MainToWorkerMessage,
  WorkerToMainMessage,
} from './claude-transport-types'

// Clear immediately so no child process spawned by this worker inherits ELECTRON_RUN_AS_NODE.
delete process.env.ELECTRON_RUN_AS_NODE

// Keep stdout strictly reserved for NDJSON protocol frames.
console.log = (...args: unknown[]) => console.error(...args)
console.info = (...args: unknown[]) => console.error(...args)

interface LoadedSdkModule {
  query: (input: {
    prompt: AsyncIterable<ClaudeUserMessage>
    options: Record<string, unknown>
  }) => LoadedSdkQuery
  forkSession?: (
    sessionId: string,
    options?: { dir?: string; upToMessageId?: string },
  ) => Promise<{ sessionId?: string }>
  getSessionMessages?: (
    sessionId: string,
    options?: { dir?: string },
  ) => Promise<Array<{ uuid: string; type: string; message: unknown }>>
}

interface LoadedSdkQuery extends AsyncIterable<ClaudeSdkMessage> {
  close(): void
  getContextUsage?: () => Promise<unknown>
  supportedCommands?: () => Promise<
    Array<{ name: string; description?: string; argumentHint?: string }>
  >
  supportedModels?: () => Promise<
    Array<{ value: string; displayName?: string; description?: string }>
  >
  initializationResult?: () => Promise<Record<string, unknown>>
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<unknown>
}

const DISCONNECT_KILL_GRACE_MS = 1_000

let sdkModule: LoadedSdkModule | null = null
let linesInterface: ReturnType<typeof createInterface> | null = null
let activeQuery: LoadedSdkQuery | null = null
let activeAbortController: AbortController | null = null
let activeChild: ClaudeSpawnedProcess | null = null
let inputEnded = false
const inputQueue: ClaudeUserMessage[] = []
let inputWake: (() => void) | null = null
let callbackSeq = 0
let shuttingDown = false
const pendingCallbacks = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()

function send(message: WorkerToMainMessage): void {
  if (process.stdout.destroyed || process.stdout.writableEnded) return
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function exitCleanlyAfterFlush(): void {
  if (shuttingDown) return
  shuttingDown = true
  linesInterface?.close()
  process.stdin.destroy()
  const exit = (): void => {
    process.exit(0)
  }
  if (process.stdout.destroyed || process.stdout.writableEnded) {
    setImmediate(exit)
    return
  }
  const fallback = setTimeout(exit, 500)
  fallback.unref()
  process.stdout.end(exit)
}

function parseSdkPath(argv: string[]): string {
  const index = argv.indexOf('--sdk-path')
  const sdkPath = index >= 0 ? argv[index + 1] : undefined
  if (!sdkPath || !isAbsolute(sdkPath) || basename(sdkPath) !== 'sdk.mjs') {
    throw new Error('Claude SDK Worker 需要绝对路径的 sdk.mjs')
  }
  return sdkPath
}

function invokeCallback(
  payload:
    | { type: 'callback.pre_tool_use'; input: ClaudePreToolUseInput; toolUseID?: string }
    | {
        type: 'callback.can_use_tool'
        toolName: string
        input: Record<string, unknown>
        options: { toolUseID: string; decisionReason?: string }
      },
  signal?: AbortSignal,
): Promise<unknown> {
  if (signal?.aborted) {
    return Promise.reject(new Error('操作已取消'))
  }
  const id = `cb-${++callbackSeq}`
  return new Promise<unknown>((resolve, reject) => {
    const onAbort = (): void => {
      pendingCallbacks.delete(id)
      reject(new Error('操作已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    pendingCallbacks.set(id, {
      resolve: (value) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      },
      reject: (error) => {
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      },
    })
    send({ ...payload, id } as WorkerToMainMessage)
  })
}

function createPromptIterable(signal: AbortSignal): AsyncIterable<ClaudeUserMessage> {
  return (async function* () {
    while (!signal.aborted) {
      if (inputQueue.length > 0) {
        yield inputQueue.shift()!
        continue
      }
      if (inputEnded) break
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          signal.removeEventListener('abort', wake)
          if (inputWake === wake) inputWake = null
          resolve()
        }
        inputWake = wake
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  })()
}

function pushUserMessage(message: ClaudeUserMessage): void {
  if (inputEnded) return
  inputQueue.push(message)
  inputWake?.()
}

function closeUserInput(): void {
  inputEnded = true
  inputWake?.()
}

function killActiveChild(): void {
  if (activeChild && activeChild.exitCode === null && activeChild.signalCode == null) {
    try {
      activeChild.kill('SIGKILL')
    } catch {
      // Child already exited.
    }
  }
}

function rejectPendingCallbacks(reason: string): void {
  for (const pending of pendingCallbacks.values()) {
    pending.reject(new Error(reason))
  }
  pendingCallbacks.clear()
}

function sanitizeChildEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const clean = { ...env }
  delete clean.ELECTRON_RUN_AS_NODE
  return clean
}

async function handleQueryStart(options: ClaudeQueryStartOptions): Promise<void> {
  if (!sdkModule) {
    send({ type: 'query.error', message: 'Claude SDK 未加载' })
    return
  }
  if (activeQuery) {
    send({ type: 'query.error', message: 'Worker 已存在活动查询' })
    return
  }
  if (!options.executablePath || !isAbsolute(options.executablePath)) {
    send({
      type: 'query.error',
      message: 'Claude Code 可执行文件路径必须是显式绝对路径，拒绝自动回退探测',
    })
    return
  }

  const abortController = new AbortController()
  activeAbortController = abortController
  const spawnForLane =
    options.lane === 'own-login' ? spawnOwnLoginClaudeProcess : spawnClaudeProcess

  const sdkOptions: Record<string, unknown> = {
    abortController,
    cwd: options.cwd,
    env: sanitizeChildEnv(options.env),
    pathToClaudeCodeExecutable: options.executablePath,
    spawnClaudeCodeProcess: (spawnOptions: ClaudeSpawnOptions) => {
      const child = spawnForLane(
        {
          ...spawnOptions,
          env: sanitizeChildEnv(spawnOptions.env),
        },
        (chunk) => send({ type: 'query.stderr', chunk }),
        options.extraSandboxDenyRules,
      )
      activeChild = child
      send({ type: 'query.spawned', pid: child.pid ?? null })
      return child
    },
  }

  if (options.additionalDirectories !== undefined)
    sdkOptions.additionalDirectories = options.additionalDirectories
  if (options.sandbox !== undefined) sdkOptions.sandbox = options.sandbox
  if (options.settingSources !== undefined) sdkOptions.settingSources = options.settingSources
  if (options.includePartialMessages !== undefined)
    sdkOptions.includePartialMessages = options.includePartialMessages
  if (options.mcpServers !== undefined) sdkOptions.mcpServers = options.mcpServers
  if (options.strictMcpConfig !== undefined) sdkOptions.strictMcpConfig = options.strictMcpConfig
  if (options.allowedTools !== undefined) sdkOptions.allowedTools = options.allowedTools
  if (options.disallowedTools !== undefined) sdkOptions.disallowedTools = options.disallowedTools
  if (options.tools !== undefined) sdkOptions.tools = options.tools
  if (options.systemPrompt !== undefined) sdkOptions.systemPrompt = options.systemPrompt
  if (options.settings !== undefined) sdkOptions.settings = options.settings
  if (options.model !== undefined) sdkOptions.model = options.model
  if (options.resume !== undefined) sdkOptions.resume = options.resume
  if (options.maxTurns !== undefined) sdkOptions.maxTurns = options.maxTurns
  if (options.persistSession !== undefined) sdkOptions.persistSession = options.persistSession
  if (options.permissionMode !== undefined) sdkOptions.permissionMode = options.permissionMode
  if (options.promptSuggestions !== undefined)
    sdkOptions.promptSuggestions = options.promptSuggestions

  if (options.hasPreToolUseHook) {
    sdkOptions.hooks = {
      PreToolUse: [
        {
          timeout: options.preToolUseTimeoutSec ?? 75,
          hooks: [
            async (input: ClaudePreToolUseInput, toolUseID?: string) => {
              const result = (await invokeCallback(
                { type: 'callback.pre_tool_use', input, toolUseID },
                abortController.signal,
              )) as ClaudePreToolUseOutput
              return result
            },
          ],
        },
      ],
    }
  }

  if (options.hasCanUseTool) {
    sdkOptions.canUseTool = async (
      toolName: string,
      input: Record<string, unknown>,
      permissionOptions: { toolUseID: string; decisionReason?: string },
    ): Promise<ClaudeCanUseToolDecision> => {
      const result = (await invokeCallback(
        {
          type: 'callback.can_use_tool',
          toolName,
          input,
          options: {
            toolUseID: permissionOptions.toolUseID,
            ...(permissionOptions.decisionReason
              ? { decisionReason: permissionOptions.decisionReason }
              : {}),
          },
        },
        abortController.signal,
      )) as ClaudeCanUseToolDecision
      return result
    }
  }

  let queryFailed = false
  try {
    const query = sdkModule.query({
      prompt: createPromptIterable(abortController.signal),
      options: sdkOptions,
    })
    activeQuery = query
    send({ type: 'query.started' })

    for await (const event of query) {
      send({ type: 'query.event', event })
    }
    send({ type: 'query.end' })
  } catch (error) {
    queryFailed = true
    send({
      type: 'query.error',
      message: error instanceof Error ? error.message : String(error),
    })
  } finally {
    closeUserInput()
    rejectPendingCallbacks('查询已结束')
    if (abortController.signal.aborted || queryFailed) {
      killActiveChild()
    }
    activeQuery = null
    activeAbortController = null
    activeChild = null
    exitCleanlyAfterFlush()
  }
}

async function handleControlRequest(id: string, method: ClaudeControlMethod): Promise<void> {
  if (!activeQuery) {
    send({ type: 'control.response', id, error: '当前没有活动 Claude 查询' })
    return
  }
  try {
    if (method === 'get_context_usage') {
      if (typeof activeQuery.getContextUsage !== 'function') {
        throw new Error('当前 Claude SDK 不支持 getContextUsage')
      }
      send({ type: 'control.response', id, result: await activeQuery.getContextUsage() })
      return
    }
    if (method === 'supported_commands') {
      if (typeof activeQuery.supportedCommands !== 'function') {
        throw new Error('当前 Claude SDK 不支持 supportedCommands')
      }
      send({ type: 'control.response', id, result: await activeQuery.supportedCommands() })
      return
    }
    if (method === 'supported_models') {
      if (typeof activeQuery.supportedModels === 'function') {
        send({ type: 'control.response', id, result: await activeQuery.supportedModels() })
        return
      }
      if (typeof activeQuery.initializationResult === 'function') {
        const init = await activeQuery.initializationResult()
        const models = Array.isArray(init?.models) ? init.models : []
        send({ type: 'control.response', id, result: models })
        return
      }
      throw new Error('当前 Claude SDK 不支持 supportedModels')
    }
    if (method === 'initialization_result') {
      if (typeof activeQuery.initializationResult !== 'function') {
        throw new Error('当前 Claude SDK 不支持 initializationResult')
      }
      send({ type: 'control.response', id, result: await activeQuery.initializationResult() })
      return
    }
    if (method === 'get_usage') {
      if (typeof activeQuery.initializationResult === 'function') {
        await activeQuery.initializationResult()
      }
      const usageFn = activeQuery.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
      if (typeof usageFn !== 'function') {
        send({
          type: 'control.response',
          id,
          result: { supported: false, reason: '当前 Claude SDK 不支持查询订阅额度' },
        })
        return
      }
      const usage = await usageFn.call(activeQuery)
      send({ type: 'control.response', id, result: { supported: true, usage } })
      return
    }
    send({ type: 'control.response', id, error: `未知控制方法: ${String(method)}` })
  } catch (error) {
    send({
      type: 'control.response',
      id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function handleSessionFork(
  id: string,
  sessionId: string,
  dir: string,
  points: ClaudeForkBranchPoint[],
): Promise<void> {
  try {
    if (!sdkModule?.forkSession || !sdkModule?.getSessionMessages) {
      throw new Error('当前 Claude SDK 不支持会话分支')
    }
    const source = await sdkModule.getSessionMessages(sessionId, { dir })
    const upToMessageId = points.at(-1)?.nativeId
    if (!upToMessageId) throw new Error('缺少分支目标消息 ID')
    const end = source.findIndex((m) => m.uuid === upToMessageId && m.type === 'assistant')
    if (end < 0) throw new Error('无法定位 Claude 分支轮次')
    const child = await sdkModule.forkSession(sessionId, { dir, upToMessageId })
    if (!child.sessionId || child.sessionId === sessionId) {
      throw new Error('Claude 分支返回了无效会话 ID')
    }
    const messages = await sdkModule.getSessionMessages(child.sessionId, { dir })
    if (
      messages.length !== end + 1 ||
      messages.some(
        (m, i) => m.type !== source[i].type || !isDeepStrictEqual(m.message, source[i].message),
      )
    ) {
      throw new Error('Claude 分支边界核验失败')
    }
    const ids = new Map(messages.map((m, i) => [source[i].uuid, m.uuid]))
    const mappedPoints = points.flatMap((p) =>
      ids.has(p.nativeId) ? [{ ...p, nativeId: ids.get(p.nativeId)! }] : [],
    )
    send({
      type: 'session.fork_result',
      id,
      result: { sessionId: child.sessionId, points: mappedPoints },
    })
  } catch (error) {
    send({
      type: 'session.fork_result',
      id,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    exitCleanlyAfterFlush()
  }
}

function handleMessage(message: MainToWorkerMessage): void {
  switch (message.type) {
    case 'query.start':
      void handleQueryStart(message.options)
      return
    case 'query.user_message':
      pushUserMessage(message.message)
      return
    case 'query.close_input':
      closeUserInput()
      return
    case 'query.close':
      closeUserInput()
      activeAbortController?.abort()
      activeQuery?.close()
      return
    case 'query.force_kill':
      closeUserInput()
      activeAbortController?.abort()
      activeQuery?.close()
      killActiveChild()
      process.exit(0)
      return
    case 'control.request':
      void handleControlRequest(message.id, message.method)
      return
    case 'callback.response': {
      const pending = pendingCallbacks.get(message.id)
      if (!pending) return
      pendingCallbacks.delete(message.id)
      if (message.error !== undefined) pending.reject(new Error(message.error))
      else pending.resolve(message.result)
      return
    }
    case 'session.fork':
      void handleSessionFork(message.id, message.sessionId, message.dir, message.points)
      return
  }
}

function shutdownOnParentDisconnect(): void {
  if (shuttingDown) return
  shuttingDown = true
  closeUserInput()
  rejectPendingCallbacks('父进程连接已断开')
  activeAbortController?.abort()
  try {
    activeQuery?.close()
  } catch {
    // Ignore close errors during shutdown.
  }
  const timer = setTimeout(() => {
    killActiveChild()
    process.exit(0)
  }, DISCONNECT_KILL_GRACE_MS)
  timer.unref()
  if (!activeChild || activeChild.exitCode !== null || activeChild.signalCode != null) {
    clearTimeout(timer)
    process.exit(0)
  }
  activeChild.once('exit', () => {
    clearTimeout(timer)
    process.exit(0)
  })
}

async function main(): Promise<void> {
  const sdkPath = parseSdkPath(process.argv.slice(2))
  const loaded = (await import(pathToFileURL(sdkPath).href)) as Partial<LoadedSdkModule>
  if (typeof loaded.query !== 'function') {
    throw new Error('加载的 Claude SDK 缺少 query() 导出')
  }
  sdkModule = loaded as LoadedSdkModule

  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  linesInterface = lines
  lines.on('line', (line) => {
    if (!line.trim()) return
    try {
      handleMessage(JSON.parse(line) as MainToWorkerMessage)
    } catch (error) {
      console.error('[ClaudeSdkWorker] 无法解析父进程消息:', error)
    }
  })
  lines.on('close', shutdownOnParentDisconnect)
  process.stdin.on('error', shutdownOnParentDisconnect)

  send({ type: 'worker.ready' })
}

void main().catch((error) => {
  console.error(
    '[ClaudeSdkWorker] 启动失败:',
    error instanceof Error ? error.message : String(error),
  )
  process.exit(1)
})
