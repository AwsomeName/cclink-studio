import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { PROJECT_JOURNAL_DIR } from '../../shared/project-journal'
import { isWorkTaskPath } from '../../shared/work-task/work-task-file'
import type { MemoryCheck } from '../../shared/workspace-memory'
import type { FileService } from '../fs/file-service'
import { SKIP_DIRS } from '../fs/file-scan'
import { scanWorkspaceFiles } from './scan-workspace-files'
import { conversationFilePath, readConversationBody } from './conversation-body-store'
import { ConversationText } from './conversation-json-file'
import {
  finalReplies,
  safeEvidence,
  type DocumentCache,
  type Evidence,
} from './workspace-memory-evidence'
import type { WorkspaceStateService } from './workspace-state-service'

export interface MemorySources {
  ownerKey: string
  task(path: string): Promise<Evidence[number] | null>
  affairs(): Promise<Evidence>
  busy(id: string): boolean
  workspace: Pick<WorkspaceStateService, 'memoryConversationIndex' | 'getConversationRevision'>
}

const matches = (name: string) => isWorkTaskPath(name)
const optional = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
  return null
}
async function stamp(path: string) {
  const stat = await lstat(path, { bigint: true }).catch(optional)
  if (!stat) return ''
  if (!stat.isFile()) throw Error('会话文件类型异常')
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('/')
}
async function reply(id: string, conversation: Record<string, unknown>) {
  const messages = conversation.messages
  const last = Array.isArray(messages) ? messages.at(-1) : undefined
  if (last?.role !== 'assistant' || !Array.isArray(last.content)) return
  // Deferred tool output, reasoning and previous messages never need materializing.
  for (const block of last.content) {
    if (block?.type !== 'text' || !(block.text instanceof ConversationText)) continue
    let text = ''
    for await (const batch of ConversationText.download([block.text])) {
      for (const part of batch.parts) text += part.text
    }
    block.text = text
  }
  const result = finalReplies({ conversations: { [id]: { messages: [last] } } }, () => false)[0]
  if (result) result.row[1] = safeEvidence(result.row[1]).slice(0, 500)
  return result
}

type CachedReply = { version: string; value: Awaited<ReturnType<typeof reply>> }

/** One disposable index per enabled local project. Events that arrive during a check stay pending. */
export class WorkspaceMemoryIndex {
  documents: DocumentCache = { documents: new Map() }
  private watcher?: { stop(): void }
  private invalid = true
  private stopped = false
  private dirty = new Map<string, boolean>()
  private tasks = new Map<string, Evidence[number] | null>()
  private affairs?: Evidence
  private replies = new Map<string, CachedReply>()
  private revision = -1
  private running = new Set<string>()
  private cachedRows?: Evidence
  private lastCheck = 0
  private owner?: string
  constructor(readonly root: string) {}
  stop() {
    this.stopped = true
    this.watcher?.stop()
    this.watcher = undefined
    this.dirty.clear()
  }
  recordPoll(at: number) {
    // A gap during backoff must survive subsequent polls until the next rebuild.
    if (at - this.lastCheck > 180000) this.invalid = true
    this.lastCheck = at
  }
  private change(path: string, rename: boolean) {
    if (this.invalid || this.stopped) return
    const name = relative(this.root, path).split(sep).join('/')
    if (!name || name.startsWith('../') || isAbsolute(name) || this.dirty.size >= 2048) {
      this.invalid = true
      return
    }
    if (
      name.startsWith('.git/') &&
      !/^\.git\/(HEAD|refs\/heads\/|packed-refs|logs\/HEAD)/.test(name)
    )
      return
    if (
      name.startsWith('.cclink-studio/') &&
      !name.startsWith(PROJECT_JOURNAL_DIR) &&
      !/^\.cclink-studio\/state\/[^/]+\.conversations(?:\/[^/]+\.json(?:\.bak)?)?$/.test(name)
    )
      return
    if (name.split('/').some((part) => SKIP_DIRS.has(part))) return
    if (
      !rename &&
      !matches(name) &&
      !this.documents.documents.has(name) &&
      !name.startsWith('.') &&
      !name.startsWith('交办/') &&
      !name.endsWith('.md')
    )
      return
    this.dirty.set(name, rename || !!this.dirty.get(name))
  }
  async collect(
    files: FileService,
    sources: MemorySources,
    check: MemoryCheck,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    if (this.stopped) throw Error('已停止')
    // Manual refresh does not depend on recursive watching. The first later
    // automatic check must build its baseline with a live watcher attached.
    if (!this.watcher) {
      this.invalid = true
      const watcher = await files
        .watchDir(
          this.root,
          (event, path) => this.change(path, event !== 'change'),
          () => {
            this.invalid = true
            this.watcher?.stop()
            this.watcher = undefined
          },
        )
        .catch((error: unknown) => {
          if (!check.manual) throw error
          return undefined
        })
      if (this.stopped || signal.aborted) {
        watcher?.stop()
        throw Error('已停止')
      }
      this.watcher = watcher
    }
    this.recordPoll(check.at)
    const rebuild = check.manual || this.invalid || this.owner !== sources.ownerKey
    this.owner = sources.ownerKey
    const changes = this.dirty
    this.dirty = new Map()
    this.invalid = !this.watcher
    if (
      !rebuild &&
      !changes.size &&
      this.cachedRows &&
      this.revision === sources.workspace.getConversationRevision(this.root, sources.ownerKey) &&
      ![...this.running].some((id) => !sources.busy(id))
    )
      return this.cachedRows
    try {
      this.warned = false
      if (rebuild) {
        this.documents = { documents: new Map() }
        this.tasks.clear()
        this.affairs = undefined
        this.revision = -1
        this.replies.clear()
        await this.scan(files, this.root, check, signal)
      } else {
        for (const [name, rename] of changes) {
          signal.throwIfAborted()
          if (name === '.git' || name.startsWith('.git/')) this.documents.git = undefined
          if (name.startsWith(PROJECT_JOURNAL_DIR)) {
            this.documents.logs = undefined
            for (const key of this.documents.documents.keys())
              if (key.startsWith(PROJECT_JOURNAL_DIR)) this.documents.documents.delete(key)
          }
          if (name === '.cclink-studio' || name.startsWith('.cclink-studio/state/'))
            this.revision = -1
          if (name === '交办' || name.startsWith('交办/')) this.affairs = undefined
          this.documents.documents.delete(name)
          if (name === 'docs')
            for (const key of this.documents.documents.keys())
              if (key.startsWith('docs/')) this.documents.documents.delete(key)
          if (name.split('/').some((s) => s.startsWith('.')) || (!matches(name) && !rename))
            continue
          const path = join(this.root, name)
          const meta = await lstat(path).catch(optional)
          const valid =
            meta && !meta.isSymbolicLink() && (await realpath(path).catch(optional)) === path
          if (!name.includes('/') && rename) {
            const existing = this.documents.root?.split('\n') ?? []
            const entry = valid ? name + (meta.isDirectory() ? '/' : '') : null
            if (
              entry
                ? !existing.includes(entry)
                : existing.includes(name) || existing.includes(name + '/')
            )
              this.documents.root = undefined
          }
          if (!valid || !meta.isDirectory()) {
            this.tasks.delete(path)
            if (rename)
              for (const key of this.tasks.keys())
                if (key.startsWith(path + sep)) this.tasks.delete(key)
            if (valid && meta.isFile() && matches(name)) this.addTask(path)
          } else if (rename) {
            for (const key of this.tasks.keys())
              if (key.startsWith(path + sep)) this.tasks.delete(key)
            await this.scan(files, path, check, signal)
          }
        }
      }
      const works: Evidence = [],
        long: Evidence = []
      for (const path of [...this.tasks.keys()].sort()) {
        const rows = isWorkTaskPath(path) ? works : long
        if (rows.length >= (rows === works ? 12 : 6)) continue
        signal.throwIfAborted()
        let row = this.tasks.get(path)
        if (!row) {
          if ((await realpath(path).catch(optional)) !== path) {
            this.tasks.delete(path)
            continue
          }
          check.files++
          row = await sources.task(path)
          if (!row) {
            this.tasks.delete(path)
            continue
          }
          this.tasks.set(path, row)
        }
        rows.push(row)
      }
      signal.throwIfAborted()
      this.affairs ??= await sources.affairs()
      signal.throwIfAborted()
      await this.refreshReplies(sources, check, signal)
      const replies = [...this.replies.values()]
        .flatMap((r) => (r.value ? [r.value] : []))
        .sort((a, b) => b.time - a.time)
        .slice(0, 5)
      this.cachedRows = [...works, ...long, ...this.affairs, ...replies.map((r) => r.row)]
      return this.cachedRows
    } catch (error) {
      this.invalid = true
      throw error
    }
  }

  private addTask(path: string) {
    if (this.tasks.size < 5000 || this.tasks.has(path)) this.tasks.set(path, null)
    else this.warnLimit()
  }

  private warned = false
  private warnLimit() {
    if (!this.warned) console.warn('项目记忆：任务列表不完整，已达到扫描上限')
    this.warned = true
  }

  private async scan(files: FileService, path: string, check: MemoryCheck, signal: AbortSignal) {
    const found = await scanWorkspaceFiles(
      files,
      path,
      matches,
      (warning) => {
        if (warning.includes('扫描上限')) this.warnLimit()
        if (warning.includes('读取失败')) throw Error('工作目录读取不完整')
      },
      () => {
        signal.throwIfAborted()
        check.directories++
      },
      { signal, prefetch: !check.manual },
    )
    signal.throwIfAborted()
    for (const name of found) this.addTask(name)
  }

  private async refreshReplies(sources: MemorySources, check: MemoryCheck, signal: AbortSignal) {
    const revision = sources.workspace.getConversationRevision(this.root, sources.ownerKey)
    if (this.revision === revision && ![...this.running].some((id) => !sources.busy(id))) return
    const { dir, projectId, ids, allowNullProjectId } =
      await sources.workspace.memoryConversationIndex(this.root, sources.ownerKey)
    signal.throwIfAborted()
    const next = new Map<string, CachedReply>()
    this.running.clear()
    if (ids.length && (await realpath(dir).catch(optional)) !== dir) throw Error('会话目录不可用')
    for (const id of ids) {
      signal.throwIfAborted()
      if (id.startsWith('internal-')) continue
      const previous = this.replies.get(id)
      if (sources.busy(id)) {
        this.running.add(id)
        if (previous) next.set(id, previous)
        continue
      }
      const path = conversationFilePath(dir, id)
      const version = async () =>
        [projectId, dir, await stamp(path), await stamp(path + '.bak')].join('|')
      const before = await version()
      if (previous?.version === before) {
        next.set(id, previous)
        continue
      }
      check.conversations++
      const body = await readConversationBody(dir, id, projectId, {
        allowNullProjectId,
        deferText: true,
      })
      if (body.status === 'failed') throw Error('会话读取失败')
      if (body.status !== 'ok') continue
      const value = await reply(id, body.conversation)
      if (before !== (await version()) || sources.busy(id)) {
        this.running.add(id)
        if (previous) next.set(id, previous)
      } else next.set(id, { version: before, value })
    }
    this.revision = revision
    this.replies = next
  }
}
