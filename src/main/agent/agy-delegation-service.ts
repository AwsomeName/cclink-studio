import { randomUUID } from 'node:crypto'
import { realpath as fsRealpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import {
  AGY_PROFILE,
  LocalAcpBackend,
  probeAcpRuntime,
  type AcpDelegationOptions,
  type AcpPermissionDecision,
  type AcpReadiness,
} from '../agent-core/backends/local-acp-backend'
import type { IAgentBackend } from '../agent-core/backends/types'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const MAX_COMMANDS = 50
const MAX_CONTINUATIONS = 3
const QUOTA_ERROR_PATTERN = /quota|exhaust|rate.?limit|resource.?exhausted/i
const AUTH_ERROR_PATTERN = /sign in|login|unauthenticated/i

const DENIED_REASON_DESCRIPTIONS: Record<string, string> = {
  'outside-project': '目标在项目文件夹之外',
  'review-mode': '当前是只读评估模式',
  'no-location': '没有给出目标路径',
  'kind-denied': '该类操作不允许',
}

export type AgyDelegationErrorCode =
  | 'AGY_MISSING'
  | 'AGY_INCOMPATIBLE'
  | 'AGY_NOT_LOGGED_IN'
  | 'AGY_QUOTA_EXHAUSTED'
  | 'AGY_TIMEOUT'
  | 'AGY_CANCELLED'
  | 'AGY_NO_LOCAL_WORKSPACE'
  | 'AGY_BUSY'
  | 'AGY_FAILED'

export interface AgyDelegationRequest {
  fullAccess?: boolean
  parentConversationId: string
  projectRoot: string | null
  task: string
  context?: string
  mode: 'review' | 'edit'
  signal?: AbortSignal
}

export type AgyDelegationResult =
  | {
      ok: true
      agyVersion: string | null
      durationMs: number
      reply: string
      changedFiles: string[]
      commands: string[]
      deniedActions: { kind: string | null; reason: string; paths: string[] }[]
    }
  | {
      ok: false
      code: AgyDelegationErrorCode
      message: string
      actionHint: string
    }

export interface AgyDelegationDiagnosticEntry {
  event: 'agent.delegation.agy'
  delegationId: string
  parentConversationId: string
  mode: 'review' | 'edit'
  agyVersion: string | null
  readiness: AcpReadiness['state'] | 'skipped'
  contextBytes: number
  durationMs: number
  outcome: 'ok' | AgyDelegationErrorCode
  changedFilesCount: number
  commandsRun: number
  continuations: number
  permissionDecisions: Array<{
    kind: string | null
    allowed: boolean
    reason: AcpPermissionDecision['reason']
  }>
}

export interface AgyDelegationServiceOptions {
  probe?: (signal?: AbortSignal) => Promise<AcpReadiness>
  createBackend?: (delegation: AcpDelegationOptions) => IAgentBackend
  realpath?: (p: string) => Promise<string>
  timeoutMs?: number
  now?: () => number
  log?: (entry: AgyDelegationDiagnosticEntry) => void
}

interface InFlightDelegation {
  abort: (reason: 'cancelled' | 'timeout') => Promise<void>
  destroy: () => Promise<void>
}

type RaceOutcome<T> =
  | { kind: 'resolved'; value: T }
  | { kind: 'rejected'; error: unknown }
  | { kind: 'interrupted' }

export class AgyDelegationService {
  private readonly probe: (signal?: AbortSignal) => Promise<AcpReadiness>
  private readonly createBackend: (delegation: AcpDelegationOptions) => IAgentBackend
  private readonly realpath: (p: string) => Promise<string>
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly log: (entry: AgyDelegationDiagnosticEntry) => void
  private readonly inFlight = new Map<string, InFlightDelegation>()
  private disposed = false

  constructor(options: AgyDelegationServiceOptions = {}) {
    this.probe = options.probe ?? ((signal) => probeAcpRuntime(AGY_PROFILE, signal))
    this.createBackend =
      options.createBackend ??
      ((delegation) =>
        new LocalAcpBackend({
          profile: AGY_PROFILE,
          workspaceRoot: join(tmpdir(), 'cclink-acp-delegation'),
          delegation,
        }))
    this.realpath = options.realpath ?? fsRealpath
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((entry) => console.log('[AgyDelegation]', JSON.stringify(entry)))
  }

  async delegate(request: AgyDelegationRequest): Promise<AgyDelegationResult> {
    const delegationId = randomUUID()
    const startedAt = this.now()
    const contextBytes = request.context ? Buffer.byteLength(request.context, 'utf8') : 0
    let agyVersion: string | null = null
    let readinessState: AcpReadiness['state'] | 'skipped' = 'skipped'
    const changedFilesSet = new Set<string>()
    const commands: string[] = []
    const deniedActions: Array<{ kind: string | null; reason: string; paths: string[] }> = []
    const loggedDecisions: AgyDelegationDiagnosticEntry['permissionDecisions'] = []
    let continuations = 0

    const emitLog = (outcome: 'ok' | AgyDelegationErrorCode): number => {
      const durationMs = Math.max(0, this.now() - startedAt)
      try {
        this.log({
          event: 'agent.delegation.agy',
          delegationId,
          parentConversationId: request.parentConversationId,
          mode: request.mode,
          agyVersion,
          readiness: readinessState,
          contextBytes,
          durationMs,
          outcome,
          changedFilesCount: changedFilesSet.size,
          commandsRun: commands.length,
          continuations,
          permissionDecisions: loggedDecisions,
        })
      } catch {
        // Diagnostics must not break delegation results.
      }
      return durationMs
    }

    const fail = (
      code: AgyDelegationErrorCode,
      message: string,
      actionHint: string,
    ): AgyDelegationResult => {
      emitLog(code)
      return { ok: false, code, message, actionHint }
    }

    if (!request.projectRoot || request.projectRoot.trim().length === 0) {
      return fail(
        'AGY_NO_LOCAL_WORKSPACE',
        '当前会话没有绑定本地项目文件夹，无法委派给本机 agy。',
        '请先在 CCLink Studio 打开一个本地项目工作空间并在其中发起会话，或询问用户是否由当前会话 Agent 直接处理。',
      )
    }

    if (this.disposed) {
      return fail('AGY_CANCELLED', 'agy 委派已取消。', '应用正在退出，本次委派已取消。')
    }

    if (this.inFlight.has(request.parentConversationId)) {
      return fail(
        'AGY_BUSY',
        '当前会话已有正在执行的 agy 委派任务。',
        '请等待当前 agy 委派结束后再试，或先由当前会话 Agent 处理其他部分。',
      )
    }

    if (request.signal?.aborted) {
      return fail(
        'AGY_CANCELLED',
        'agy 委派已取消。',
        '本次委派已被取消；如需继续，请按用户下一步指示处理。',
      )
    }

    let abortReason: 'cancelled' | 'timeout' | null = null
    const runAbortController = new AbortController()
    let backend: IAgentBackend | null = null
    let abortPromise: Promise<void> | null = null
    let destroyPromise: Promise<void> | null = null
    let resolveInterrupt: (() => void) | null = null
    const interruptPromise = new Promise<void>((resolve) => {
      resolveInterrupt = resolve
    })

    const abortRun = (reason: 'cancelled' | 'timeout'): Promise<void> => {
      if (!abortReason) abortReason = reason
      if (!runAbortController.signal.aborted) runAbortController.abort()
      abortPromise ??= Promise.resolve()
        .then(() => backend?.abort())
        .catch(() => undefined)
        .then(() => {
          resolveInterrupt?.()
        })
      return abortPromise
    }

    const destroyBackend = (): Promise<void> => {
      if (!backend) return Promise.resolve()
      const target = backend
      destroyPromise ??= Promise.resolve()
        .then(() => target.destroy())
        .catch(() => undefined)
      return destroyPromise
    }

    const entry: InFlightDelegation = { abort: abortRun, destroy: destroyBackend }
    this.inFlight.set(request.parentConversationId, entry)

    const onSignalAbort = (): void => {
      void abortRun('cancelled')
    }
    request.signal?.addEventListener('abort', onSignalAbort, { once: true })
    const timer = setTimeout(() => {
      void abortRun('timeout')
    }, this.timeoutMs)

    try {
      let canonicalProjectRoot: string
      try {
        canonicalProjectRoot = await this.realpath(request.projectRoot)
      } catch (error) {
        return fail(
          'AGY_NO_LOCAL_WORKSPACE',
          `当前本地项目文件夹不可用：${toErrorMessage(error)}`,
          '请确认当前项目的本地目录仍然存在且有访问权限，或询问用户是否由当前会话 Agent 直接处理。',
        )
      }

      const probeOutcome = await raceInterrupt(
        this.probe(runAbortController.signal),
        interruptPromise,
      )
      if (abortReason === 'cancelled' || request.signal?.aborted) {
        await abortRun('cancelled')
        return cancelledResult(fail)
      }
      if (abortReason === 'timeout') {
        await abortRun('timeout')
        return timeoutResult(fail, this.timeoutMs)
      }
      if (probeOutcome.kind === 'interrupted') {
        return cancelledResult(fail)
      }
      if (probeOutcome.kind === 'rejected') {
        return fail(
          'AGY_FAILED',
          `探测本机 agy 失败：${toErrorMessage(probeOutcome.error)}`,
          '请在终端运行 agy 检查安装、网络与登录状态后重试，并询问用户是否先由你代为处理。',
        )
      }

      const readiness = probeOutcome.value
      readinessState = readiness.state
      agyVersion = readiness.version ?? null

      if (readiness.state === 'missing') {
        return fail(
          'AGY_MISSING',
          readiness.message || '未找到本机 agy（Antigravity CLI）可执行文件。',
          `请先安装 Antigravity CLI（agy ≥ ${AGY_PROFILE.minVersion}），确保可执行文件位于 ${AGY_PROFILE.locations().join('、')} 或系统 PATH 中；并询问用户是否先由你代为处理。`,
        )
      }
      if (readiness.state === 'incompatible') {
        return fail(
          'AGY_INCOMPATIBLE',
          readiness.message || `本机 agy 版本低于最低要求 ${AGY_PROFILE.minVersion}。`,
          `请将本机 Antigravity CLI（agy）升级至 ${AGY_PROFILE.minVersion} 或更高版本后重试，并询问用户是否先由你代为处理。`,
        )
      }
      if (readiness.state === 'not-logged-in') {
        return fail(
          'AGY_NOT_LOGGED_IN',
          readiness.message || '本机 agy 尚未登录。',
          `${AGY_PROFILE.loginHint}；并询问用户是否先由你代为处理。`,
        )
      }
      if (readiness.state !== 'ready') {
        return fail(
          'AGY_FAILED',
          readiness.message || '本机 agy 当前不可用。',
          '请在终端运行 agy 检查网络与登录状态后重试，并询问用户是否先由你代为处理。',
        )
      }

      const pendingExecuteCommands: Array<string | null> = []
      let unmatchedAllowedExecutes = 0

      const activeBackend = this.createBackend({
        projectRoot: canonicalProjectRoot,
        fullAccess: request.fullAccess,
        mode: request.mode,
        onPermission: (decision) => {
          loggedDecisions.push({
            kind: decision.kind,
            allowed: decision.allowed,
            reason: decision.reason,
          })
          if (decision.allowed) {
            if (
              decision.kind === 'edit' ||
              decision.kind === 'delete' ||
              decision.kind === 'move'
            ) {
              for (const targetPath of decision.paths) {
                changedFilesSet.add(relative(canonicalProjectRoot, targetPath) || '.')
              }
            } else if (decision.kind === 'execute') {
              if (pendingExecuteCommands.length > 0) {
                const commandText = pendingExecuteCommands.shift() ?? null
                if (commandText && commands.length < MAX_COMMANDS) commands.push(commandText)
              } else {
                unmatchedAllowedExecutes += 1
              }
            }
          } else {
            deniedActions.push({
              kind: decision.kind,
              reason: decision.reason,
              paths: [...decision.paths],
            })
            if (decision.kind === 'execute' && pendingExecuteCommands.length > 0) {
              pendingExecuteCommands.shift()
            }
          }
        },
        onToolCall: (call) => {
          if (call.kind !== 'execute') return
          const commandText = extractExecuteCommand(call)
          if (unmatchedAllowedExecutes > 0) {
            unmatchedAllowedExecutes -= 1
            if (commandText && commands.length < MAX_COMMANDS) commands.push(commandText)
          } else {
            pendingExecuteCommands.push(commandText)
          }
        },
      })
      backend = activeBackend

      const turnReplies: string[] = []
      let currentTurnReply = ''
      activeBackend.onEvent((type, data) => {
        if (type !== 'complete' || !data || typeof data !== 'object') return
        const payload = data as {
          text?: unknown
          result?: unknown
          event?: { text?: unknown } | null
        }
        if (typeof payload.event?.text === 'string') {
          currentTurnReply = payload.event.text
        } else if (typeof payload.text === 'string') {
          currentTurnReply = payload.text
        } else if (typeof payload.result === 'string') {
          currentTurnReply = payload.result
        }
      })

      const currentAbortReason = (): 'cancelled' | 'timeout' | null => abortReason

      let nextPrompt = buildDelegationPrompt({
        projectRoot: canonicalProjectRoot,
        fullAccess: request.fullAccess,
        mode: request.mode,
        task: request.task,
        context: request.context,
      })

      for (let turn = 0; turn <= MAX_CONTINUATIONS; turn += 1) {
        const reasonBeforeTurn = currentAbortReason()
        if (reasonBeforeTurn === 'cancelled' || request.signal?.aborted) {
          await abortRun('cancelled')
          return cancelledResult(fail)
        }
        if (reasonBeforeTurn === 'timeout') {
          await abortRun('timeout')
          return timeoutResult(fail, this.timeoutMs)
        }

        const deniedCountBeforeTurn = deniedActions.length
        currentTurnReply = ''
        pendingExecuteCommands.length = 0
        unmatchedAllowedExecutes = 0

        const sendOutcome = await raceInterrupt(
          activeBackend.sendMessage(nextPrompt, {}),
          interruptPromise,
        )

        const reasonAfterTurn = currentAbortReason()
        if (reasonAfterTurn === 'cancelled' || request.signal?.aborted) {
          await abortRun('cancelled')
          return cancelledResult(fail)
        }
        if (reasonAfterTurn === 'timeout') {
          await abortRun('timeout')
          return timeoutResult(fail, this.timeoutMs)
        }
        if (sendOutcome.kind === 'interrupted') {
          return cancelledResult(fail)
        }
        if (sendOutcome.kind === 'rejected') {
          const message = toErrorMessage(sendOutcome.error)
          if (QUOTA_ERROR_PATTERN.test(message)) {
            return fail(
              'AGY_QUOTA_EXHAUSTED',
              `本机 agy 额度或速率限制已用尽：${message}`,
              '请告诉用户这是本机 Antigravity（agy）配额或速率限制已用尽而非 Studio 故障，稍后再试或检查 agy 额度，并询问是否由当前会话 Agent 继续处理。',
            )
          }
          if (AUTH_ERROR_PATTERN.test(message)) {
            return fail(
              'AGY_NOT_LOGGED_IN',
              `本机 agy 未登录或登录已过期：${message}`,
              `${AGY_PROFILE.loginHint}；并询问用户是否先由你代为处理。`,
            )
          }
          return fail(
            'AGY_FAILED',
            `agy 执行失败：${message}`,
            '请在终端运行 agy 检查状态与网络后重试，并询问用户是否由当前会话 Agent 代为处理。',
          )
        }

        if (currentTurnReply.trim().length > 0) {
          turnReplies.push(currentTurnReply)
        }

        const newlyDenied = deniedActions.slice(deniedCountBeforeTurn)
        if (newlyDenied.length === 0 || turn >= MAX_CONTINUATIONS) {
          break
        }

        if (this.now() - startedAt >= this.timeoutMs) {
          await abortRun('timeout')
          return timeoutResult(fail, this.timeoutMs)
        }

        continuations += 1
        nextPrompt = buildContinuationPrompt(newlyDenied)
      }

      const durationMs = emitLog('ok')
      return {
        ok: true,
        agyVersion,
        durationMs,
        reply: turnReplies.join('\n\n'),
        changedFiles: [...changedFilesSet],
        commands,
        deniedActions,
      }
    } finally {
      clearTimeout(timer)
      request.signal?.removeEventListener('abort', onSignalAbort)
      if (this.inFlight.get(request.parentConversationId) === entry) {
        this.inFlight.delete(request.parentConversationId)
      }
      await destroyBackend()
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const entries = [...this.inFlight.values()]
    this.inFlight.clear()
    await Promise.allSettled(
      entries.map(async (entry) => {
        await entry.abort('cancelled')
        await entry.destroy()
      }),
    )
  }
}

function buildDelegationPrompt(input: {
  fullAccess?: boolean
  projectRoot: string
  mode: 'review' | 'edit'
  task: string
  context?: string
}): string {
  const modeInstruction =
    input.mode === 'review'
      ? 'review → 只读评估，不要修改文件或运行命令。'
      : input.fullAccess
        ? 'edit → 完全访问，可按任务跨项目读写、运行命令和联网，自行决定执行细节，不追问。'
        : 'edit → 可以在项目内修改文件、运行命令；不要改动项目目录以外的任何东西。'
  const lines = [
    `你是被 CCLink Studio 会话 Agent 委派的协作者。当前工作目录就是用户项目根目录：${input.projectRoot}。`,
    `模式：${modeInstruction}`,
    `任务：${input.task}`,
  ]
  if (input.context && input.context.trim().length > 0) {
    lines.push(`补充上下文：${input.context}`)
  }
  lines.push('完成后用中文给出结论；若改了文件，列出改了什么。')
  return lines.join('\n')
}

function describeDeniedAction(item: { kind: string | null; reason: string }): string {
  const kind = item.kind && item.kind.trim().length > 0 ? item.kind.trim() : 'unknown'
  const reasonText = DENIED_REASON_DESCRIPTIONS[item.reason] ?? item.reason
  return `${kind}（${reasonText}）`
}

function buildContinuationPrompt(
  denied: ReadonlyArray<{ kind: string | null; reason: string }>,
): string {
  const details = denied.map(describeDeniedAction).join('；')
  return `上一步操作被 CCLink Studio 拒绝：${details}。不要再尝试这些操作，继续完成原任务中剩余可以做的部分，最后用中文汇报每一步的结果（包括哪些被拒绝）。`
}

function extractExecuteCommand(call: {
  kind: string | null
  title: string | null
  input: unknown
}): string | null {
  if (typeof call.title === 'string' && call.title.trim().length > 0) {
    return call.title.trim()
  }
  if (call.input && typeof call.input === 'object' && !Array.isArray(call.input)) {
    const command = (call.input as Record<string, unknown>).command
    if (typeof command === 'string' && command.trim().length > 0) {
      return command.trim()
    }
  }
  return null
}

function raceInterrupt<T>(
  operation: Promise<T>,
  interrupt: Promise<void>,
): Promise<RaceOutcome<T>> {
  const guarded = operation.then(
    (value): RaceOutcome<T> => ({ kind: 'resolved', value }),
    (error: unknown): RaceOutcome<T> => ({ kind: 'rejected', error }),
  )
  const interrupted = interrupt.then((): RaceOutcome<T> => ({ kind: 'interrupted' }))
  return Promise.race([guarded, interrupted])
}

type FailBuilder = (
  code: AgyDelegationErrorCode,
  message: string,
  actionHint: string,
) => AgyDelegationResult

function cancelledResult(fail: FailBuilder): AgyDelegationResult {
  return fail(
    'AGY_CANCELLED',
    'agy 委派已取消。',
    '本次委派已被取消；如需继续，请按用户下一步指示处理。',
  )
}

function timeoutResult(fail: FailBuilder, timeoutMs: number): AgyDelegationResult {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000))
  return fail(
    'AGY_TIMEOUT',
    `agy 委派执行超过 ${seconds} 秒超时，已中止。`,
    '可以将任务拆小后重新委派给 agy，或询问用户是否由当前会话 Agent 接手完成。',
  )
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
