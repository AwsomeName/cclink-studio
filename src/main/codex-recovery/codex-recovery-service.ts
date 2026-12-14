import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import {
  codexRecoveryApplyResultSchema,
  codexRecoveryScanResultSchema,
  type CodexRecoveryApplyItem,
  type CodexRecoveryApplyResult,
  type CodexRecoveryItem,
  type CodexRecoveryScanResult,
} from '../../shared/codex-recovery'
import { codexHomeDirectory, codexRolloutFiles } from '../usage/model-usage-codex-import'
import {
  compareRolloutTranscript,
  type CodexRecoveryPlan,
  type SavedConversationInput,
} from './compare'
import { parseRolloutTranscript, type RolloutTranscript } from './rollout-transcript'

type MaybePromise<T> = T | Promise<T>

export interface CodexRecoveryServiceDeps {
  codexHome?: string
  readConversations: (workspacePath: string) => MaybePromise<readonly SavedConversationInput[]>
  writeConversations: (
    workspacePath: string,
    conversations: SavedConversationInput[],
  ) => MaybePromise<void>
  isConversationBusy: (id: string) => MaybePromise<boolean>
}

function transcriptLastTimestamp(transcript: RolloutTranscript): number {
  const lastTurn = transcript.turns[transcript.turns.length - 1]
  if (!lastTurn) return 0
  return Math.max(lastTurn.startedAt, lastTurn.completedAt ?? 0)
}

function isBetterTranscript(candidate: RolloutTranscript, current: RolloutTranscript): boolean {
  if (candidate.turns.length !== current.turns.length) {
    return candidate.turns.length > current.turns.length
  }
  const candidateBlocks = candidate.turns.reduce((sum, turn) => sum + turn.content.length, 0)
  const currentBlocks = current.turns.reduce((sum, turn) => sum + turn.content.length, 0)
  if (candidateBlocks !== currentBlocks) return candidateBlocks > currentBlocks
  return transcriptLastTimestamp(candidate) > transcriptLastTimestamp(current)
}

function createCanonicalPathResolver(): (targetPath: string) => Promise<string> {
  const cache = new Map<string, Promise<string>>()
  return (targetPath: string) => {
    const resolved = resolve(targetPath)
    let pending = cache.get(resolved)
    if (!pending) {
      pending = realpath(resolved).catch(() => resolved)
      cache.set(resolved, pending)
    }
    return pending
  }
}

function resolveScanItemNote(
  plan: Exclude<CodexRecoveryPlan, { kind: 'up-to-date' }>,
  busy: boolean,
): string {
  if (busy) return '会话正在运行，请先等它结束'
  if (plan.kind === 'append') return '补进原会话'
  return plan.note
}

function scanSummaryMessage(itemCount: number, failedFiles: number): string | undefined {
  if (itemCount === 0 && failedFiles > 0) {
    return `有 ${failedFiles} 条 Codex 记录无法读取`
  }
  if (itemCount === 0) {
    return '没有可找回的对话'
  }
  if (failedFiles > 0) {
    return `另有 ${failedFiles} 条记录无法读取`
  }
  return undefined
}

export class CodexRecoveryService {
  private readonly codexHome: string

  constructor(private readonly deps: CodexRecoveryServiceDeps) {
    this.codexHome = deps.codexHome ?? codexHomeDirectory()
  }

  async scan(workspacePath: string): Promise<CodexRecoveryScanResult> {
    if (!existsSync(this.codexHome)) {
      return codexRecoveryScanResultSchema.parse({
        items: [],
        failedFiles: 0,
        message: '未找到本机 Codex 记录',
      })
    }

    const canonicalPath = createCanonicalPathResolver()
    const targetWorkspacePath = await canonicalPath(workspacePath)
    const conversations = await this.deps.readConversations(workspacePath)

    let files: string[]
    try {
      files = await codexRolloutFiles(this.codexHome)
    } catch {
      return codexRecoveryScanResultSchema.parse({
        items: [],
        failedFiles: 1,
        message: '无法读取本机 Codex 记录目录',
      })
    }

    const transcripts = new Map<string, RolloutTranscript>()
    let failedFiles = 0

    for (const file of files) {
      try {
        const transcript = await parseRolloutTranscript(file, {
          acceptMeta: async ({ cwd }) => (await canonicalPath(cwd)) === targetWorkspacePath,
        })
        if (!transcript) continue
        const previous = transcripts.get(transcript.threadId)
        if (!previous || isBetterTranscript(transcript, previous)) {
          transcripts.set(transcript.threadId, transcript)
        }
      } catch {
        failedFiles += 1
      }
    }

    const items: CodexRecoveryItem[] = []
    for (const transcript of transcripts.values()) {
      const plan = compareRolloutTranscript(transcript, conversations, {
        workspacePath,
      })
      if (plan.kind === 'up-to-date') continue

      const busy = plan.conversationId
        ? Boolean(await this.deps.isConversationBusy(plan.conversationId))
        : false
      const note = resolveScanItemNote(plan, busy)

      items.push({
        threadId: plan.threadId,
        conversationId: plan.conversationId,
        title: plan.title,
        kind: plan.kind,
        missingTurns: plan.missingTurns,
        lastAt: plan.lastAt,
        preselected: busy ? false : plan.preselected,
        ...(busy ? { busy: true } : {}),
        note,
      })
    }

    items.sort(
      (left, right) => right.lastAt - left.lastAt || left.threadId.localeCompare(right.threadId),
    )

    const message = scanSummaryMessage(items.length, failedFiles)

    return codexRecoveryScanResultSchema.parse({
      items,
      failedFiles,
      ...(message ? { message } : {}),
    })
  }

  async apply(
    workspacePath: string,
    threadIds: readonly string[],
  ): Promise<CodexRecoveryApplyResult> {
    if (threadIds.length === 0) return []

    const canonicalPath = createCanonicalPathResolver()
    const targetWorkspacePath = await canonicalPath(workspacePath)
    const existing = await this.deps.readConversations(workspacePath)
    const working: SavedConversationInput[] = existing.map((conversation) =>
      structuredClone(conversation),
    )

    const wantedSet = new Set(threadIds)
    const transcripts = new Map<string, RolloutTranscript>()
    const failedThreadIds = new Set<string>()
    let listingFailed = false

    if (existsSync(this.codexHome)) {
      let files: string[] = []
      try {
        files = await codexRolloutFiles(this.codexHome)
      } catch {
        listingFailed = true
      }

      for (const file of files) {
        let observedThreadId: string | null = null
        try {
          const transcript = await parseRolloutTranscript(file, {
            acceptMeta: async ({ threadId, cwd }) => {
              observedThreadId = threadId
              if (!wantedSet.has(threadId)) return false
              return (await canonicalPath(cwd)) === targetWorkspacePath
            },
          })
          if (!transcript) continue
          const previous = transcripts.get(transcript.threadId)
          if (!previous || isBetterTranscript(transcript, previous)) {
            transcripts.set(transcript.threadId, transcript)
          }
        } catch {
          if (observedThreadId && wantedSet.has(observedThreadId)) {
            failedThreadIds.add(observedThreadId)
          } else {
            const name = basename(file)
            for (const wanted of wantedSet) {
              if (name.endsWith(`-${wanted}.jsonl`)) {
                failedThreadIds.add(wanted)
              }
            }
          }
        }
      }
    }

    const results: CodexRecoveryApplyItem[] = []
    const changedIds = new Set<string>()

    for (const threadId of threadIds) {
      if (listingFailed) {
        results.push({
          threadId,
          ok: false,
          status: 'failed',
          message: '无法读取本机 Codex 记录目录',
        })
        continue
      }

      const transcript = transcripts.get(threadId)
      if (!transcript) {
        if (failedThreadIds.has(threadId)) {
          results.push({
            threadId,
            ok: false,
            status: 'failed',
            message: '读取 Codex 记录失败',
          })
        } else {
          results.push({
            threadId,
            ok: false,
            status: 'not-found',
            message: '未找到该项目的 Codex 记录',
          })
        }
        continue
      }

      const plan = compareRolloutTranscript(transcript, working, {
        workspacePath,
      })

      if (plan.kind === 'up-to-date') {
        results.push({
          threadId,
          ok: true,
          status: 'up-to-date',
          conversationId: plan.conversationId,
          recoveredTurns: 0,
          message: '已是最新，无需找回',
        })
        continue
      }

      const isBusy = plan.conversationId
        ? Boolean(await this.deps.isConversationBusy(plan.conversationId))
        : false
      if (isBusy) {
        results.push({
          threadId,
          ok: false,
          status: 'busy',
          kind: plan.kind,
          conversationId: plan.conversationId,
          message: '会话正在运行，请先等它结束',
        })
        continue
      }

      if (plan.kind === 'append') {
        const targetIndex = working.findIndex((item) => item.id === plan.conversationId)
        if (targetIndex < 0) {
          results.push({
            threadId,
            ok: false,
            status: 'failed',
            message: '目标会话已不存在',
          })
          continue
        }
        const current = working[targetIndex]!
        working[targetIndex] = {
          ...current,
          messages: plan.messages,
          updatedAt: Math.max((current.updatedAt ?? 0) + 1, plan.lastAt),
        }
        changedIds.add(current.id)
        results.push({
          threadId,
          ok: true,
          status: 'recovered',
          kind: 'append',
          conversationId: plan.conversationId,
          recoveredTurns: plan.missingTurns,
          message: `已补回 ${plan.missingTurns} 轮对话`,
        })
        continue
      }

      working.push(plan.conversation)
      changedIds.add(plan.conversation.id)
      results.push({
        threadId,
        ok: true,
        status: 'recovered',
        kind: plan.kind,
        conversationId: plan.conversation.id,
        recoveredTurns: plan.missingTurns,
        message: plan.kind === 'copy' ? '已另建“（找回）”副本' : '已找回为新会话',
      })
    }

    if (changedIds.size > 0) {
      await this.deps.writeConversations(
        workspacePath,
        working.filter((conversation) => changedIds.has(conversation.id)),
      )
    }

    return codexRecoveryApplyResultSchema.parse(results)
  }
}
