import { homedir } from 'node:os'
import { realpath, readdir, readFile, stat } from 'node:fs/promises'
import { basename, resolve, join, isAbsolute } from 'node:path'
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
import { parseClaudeTranscript } from './claude-transcript'
import {
  parseRolloutTranscript,
  type ParseRolloutOptions,
  type RolloutTranscript,
} from './rollout-transcript'

type MaybePromise<T> = T | Promise<T>

export interface CodexRecoveryServiceDeps {
  codexHome?: string
  claudeConfigDir?: string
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

type TranscriptRank = [turns: number, blocks: number, lastAt: number]

/** The same session can exist twice, e.g. plain and compressed; the fuller record wins. */
function rankTranscript(transcript: RolloutTranscript): TranscriptRank {
  return [
    transcript.turns.length,
    transcript.turns.reduce((sum, turn) => sum + turn.content.length, 0),
    transcriptLastTimestamp(transcript),
  ]
}

function outranks(candidate: TranscriptRank, current: TranscriptRank): boolean {
  const index = candidate.findIndex((value, position) => value !== current[position])
  return index >= 0 && candidate[index]! > current[index]!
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
  if (plan.kind === 'append')
    return plan.importedFrom
      ? `有 ${plan.missingTurns} 轮新内容`
      : `缺 ${plan.missingTurns} 轮，补进原会话`
  return plan.note
}

function scanSummaryMessage(itemCount: number, failedFiles: number): string | undefined {
  if (itemCount === 0 && failedFiles > 0) {
    return `有 ${failedFiles} 条记录无法读取`
  }
  if (itemCount === 0) {
    return '没有可导入的会话'
  }
  if (failedFiles > 0) {
    return `另有 ${failedFiles} 条记录无法读取`
  }
  return undefined
}

/** Codex's own session names; a later line for the same id replaces an earlier one. */
async function codexSessionNames(codexHome: string): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const body = await readFile(join(codexHome, 'session_index.jsonl'), 'utf8').catch(() => '')
  for (const line of body.split('\n')) {
    try {
      const row = JSON.parse(line) as { id?: unknown; thread_name?: unknown } | null
      if (typeof row?.id !== 'string' || typeof row.thread_name !== 'string') continue
      if (row.thread_name.trim()) names.set(row.id, row.thread_name.trim())
    } catch {
      // Codex may be appending this line right now.
    }
  }
  return names
}

export class CodexRecoveryService {
  private readonly codexHome: string

  constructor(private readonly deps: CodexRecoveryServiceDeps) {
    this.codexHome = deps.codexHome ?? codexHomeDirectory()
  }

  /**
   * Reads this project's records one at a time and keeps only what `pick` returns for each, so a
   * scan never holds every conversation body in memory.
   */
  private async discover<T>(
    workspacePath: string,
    pick: (key: string, transcript: RolloutTranscript) => MaybePromise<T>,
    wanted?: ReadonlySet<string>,
  ) {
    const names = await codexSessionNames(this.codexHome)
    const canonicalPath = createCanonicalPathResolver()
    const target = await canonicalPath(workspacePath)
    const found = new Map<string, { rank: TranscriptRank; value: T }>()
    const hiddenIds = new Set<string>()
    const failedThreadIds = new Set<string>()
    let failedFiles = 0
    const failed = () => {
      failedFiles++
    }
    const read = async (file: string, claude: boolean) => {
      let key = ''
      const acceptMeta: NonNullable<ParseRolloutOptions['acceptMeta']> = async ({
        threadId,
        cwd,
        source,
        hidden,
      }) => {
        if (!/^[a-zA-Z0-9_-]{1,200}$/.test(threadId)) throw Error('Invalid session id')
        key = source === 'studio' ? threadId : source + ':' + threadId
        if (wanted && !wanted.has(key)) return false
        // Session worktrees share project ownership, never native recovery history.
        if (!isAbsolute(cwd) || (await canonicalPath(cwd)) !== target) return false
        if (hidden) hiddenIds.add(key)
        return !hidden
      }
      try {
        const transcript = await (claude ? parseClaudeTranscript : parseRolloutTranscript)(file, {
          includeExternal: true,
          acceptMeta,
        })
        if (!transcript) return
        if (transcript.turns.some((t) => t.turnId.length > 512)) throw Error('Invalid turn id')
        if (transcript.source === 'codex') transcript.title = names.get(transcript.threadId)
        const rank = rankTranscript(transcript)
        const previous = found.get(key)
        if (!previous || outranks(rank, previous.rank))
          found.set(key, { rank, value: await pick(key, transcript) })
      } catch {
        failed()
        if (key) failedThreadIds.add(key)
        else
          for (const id of wanted ?? []) {
            const raw = id.split(':').at(-1)
            const name = basename(file).replace(/\.zst$/, '')
            if (name === raw + '.jsonl' || name.endsWith('-' + raw + '.jsonl'))
              failedThreadIds.add(id)
          }
      }
    }
    try {
      for (const file of await codexRolloutFiles(this.codexHome, undefined, true))
        await read(file, false)
    } catch {
      failed()
    }
    const projects = join(
      this.deps.claudeConfigDir ?? (process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')),
      'projects',
    )
    try {
      if ((await stat(projects)).isDirectory()) {
        for (const dir of await readdir(projects, { withFileTypes: true })) {
          if (!dir.isDirectory()) continue
          const folder = join(projects, dir.name)
          try {
            for (const file of await readdir(folder, { withFileTypes: true })) {
              if (file.isFile() && file.name.endsWith('.jsonl'))
                await read(join(folder, file.name), true)
            }
          } catch {
            failed()
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed()
    }
    return { found, failedThreadIds, failedFiles, hiddenCount: hiddenIds.size }
  }

  async scan(workspacePath: string): Promise<CodexRecoveryScanResult> {
    let saved: MaybePromise<readonly SavedConversationInput[]> | undefined
    const { found, failedFiles, hiddenCount } = await this.discover(
      workspacePath,
      async (key, transcript): Promise<CodexRecoveryItem | null> => {
        saved ??= this.deps.readConversations(workspacePath)
        const plan = compareRolloutTranscript(transcript, await saved, { workspacePath })
        if (plan.kind === 'up-to-date') return null
        const busy = plan.conversationId
          ? Boolean(await this.deps.isConversationBusy(plan.conversationId))
          : false
        return {
          threadId: key,
          source: transcript.source ?? 'studio',
          totalTurns: transcript.turns.length,
          conversationId: plan.conversationId,
          title: plan.title,
          kind: plan.kind,
          missingTurns: plan.missingTurns,
          lastAt: plan.lastAt,
          preselected: busy ? false : plan.preselected,
          ...(busy ? { busy: true } : {}),
          note: resolveScanItemNote(plan, busy),
        }
      },
    )
    const items = [...found.values()].flatMap(({ value }) => (value ? [value] : []))

    items.sort(
      (left, right) => right.lastAt - left.lastAt || left.threadId.localeCompare(right.threadId),
    )

    const message = scanSummaryMessage(items.length, failedFiles)

    return codexRecoveryScanResultSchema.parse({
      items,
      hiddenCount,
      failedFiles,
      ...(message ? { message } : {}),
    })
  }

  async apply(
    workspacePath: string,
    threadIds: readonly string[],
  ): Promise<CodexRecoveryApplyResult> {
    if (threadIds.length === 0) return []

    const { found, failedThreadIds } = await this.discover(
      workspacePath,
      (_key, transcript) => transcript,
      new Set(threadIds),
    )
    const existing = await this.deps.readConversations(workspacePath)
    const working: SavedConversationInput[] = existing.map((conversation) =>
      structuredClone(conversation),
    )

    const results: CodexRecoveryApplyItem[] = []
    const changedIds = new Set<string>()

    for (const threadId of threadIds) {
      const transcript = found.get(threadId)?.value
      if (!transcript) {
        if (failedThreadIds.has(threadId)) {
          results.push({
            threadId,
            ok: false,
            status: 'failed',
            message: '读取会话记录失败',
          })
        } else {
          results.push({
            threadId,
            ok: false,
            status: 'not-found',
            message: '未找到该项目的会话记录',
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
          message: '已是最新，无需导入',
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
          // Asking for new content in an archived copy means the user wants to see it again.
          ...(plan.importedFrom ? { importedFrom: plan.importedFrom, archivedAt: null } : {}),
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
          message: `已导入 ${plan.missingTurns} 轮对话`,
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
        message: plan.kind === 'copy' ? '已另建副本' : '已导入为新会话',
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
