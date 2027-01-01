import { stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { sessionKey } from '../agent/task-sessions'
import { TaskSessions, type SessionEntry, type SessionFile } from '../agent/task-sessions'
import { projectAffairDiscussion } from '../project-affair/project-affair-discussion'
import { ProjectAffairFiles } from '../project-affair/project-affair-files'
import type {
  ConversationRunBinding,
  PreparedRun,
  BindingInput,
} from '../agent/conversation-run-binding'
import {
  isProjectAffairPath,
  type ProjectAffairSnapshot,
} from '../../shared/project-affair/project-affair'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { FileService } from '../fs/file-service'
import type { HistoryReader, HistorySnapshot } from '../history/history-reader'

type SessionTarget = HistorySnapshot | ProjectAffairSnapshot

function verifyTaskRoot(entry: Pick<SessionEntry, 'root' | 'directoryIdentity'>): string {
  const disk = workspaceDirectoryIdentity(entry.root, { allowAlias: true })
  if (!disk || (entry.directoryIdentity && entry.directoryIdentity !== disk))
    throw Error('能力任务原目录已变化或不可用，保留原绑定')
  return disk
}

export class ProjectAffairBinding implements ConversationRunBinding {
  private readonly sessions: TaskSessions
  readonly affairFiles: ProjectAffairFiles
  constructor(
    private readonly options: {
      storePath: string
      capabilityBound?: (id: string) => Promise<boolean>
      service: HistoryReader
      files: FileService
    },
  ) {
    this.sessions = new TaskSessions(options.storePath)
    this.affairFiles = new ProjectAffairFiles(options.files)
  }

  private access<T>(root: string, operation: () => Promise<T>): Promise<T> {
    return this.options.files.withAccess(
      { trustedWorkspace: { kind: 'local', rootPath: root } },
      operation,
    )
  }

  private async binding(
    data: SessionFile,
    snapshot: SessionTarget,
    suppliedRoot?: string,
    create = false,
  ) {
    const projectAffair = 'id' in snapshot
    const id = projectAffair ? snapshot.id : snapshot.document?.properties.id
    if (!id) {
      if (create) throw Error('任务文件格式有误，不能绑定')
      return
    }
    const path = resolve(snapshot.path)
    const parts = snapshot.relativePath.split('/')
    const root = resolve(path, ...parts.map(() => '..'))
    if (
      parts.some((part) => !part || part === '.' || part === '..') ||
      resolve(root, ...parts) !== path ||
      (suppliedRoot && resolve(suppliedRoot) !== root)
    )
      throw Error('能力任务与项目目录不匹配')
    const key = sessionKey(root, path, id)
    const exact = data.tasks[key]
    if (exact) {
      exact.directoryIdentity = verifyTaskRoot(exact)
      return exact
    }
    // Only follow an unambiguous rename inside this root. Coexisting copies
    // get independent identities even when their frontmatter is identical.
    const candidates = Object.entries(data.tasks).filter(
      ([, e]) =>
        e.root === root && e.taskId === id && isProjectAffairPath(e.taskPath) === projectAffair,
    )
    const missing = []
    for (const [old, entry] of candidates) {
      entry.directoryIdentity = verifyTaskRoot(entry)
      const exists = await stat(entry.taskPath).catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (!exists) missing.push({ old, entry })
    }
    if (missing.length) {
      const matches = projectAffair
        ? await this.affairFiles.list(root)
        : await this.access(root, () =>
            this.options.service.list(root, (message) => {
              throw Error(message)
            }),
          )
      if (missing.length !== 1 || matches.filter((t) => t.id === id).length !== 1)
        throw Error('能力任务副本或运行存在冲突，已保留原绑定')
      const { old, entry } = missing[0]!
      delete data.tasks[old]
      return (data.tasks[key] = { ...entry, taskPath: path })
    }
    if (create)
      return (data.tasks[key] = {
        taskId: id,
        baseline: randomUUID(),
        directoryIdentity: verifyTaskRoot({ root }),
        taskPath: path,
        root,
        conversationIds: [],
        current: null,
      })
  }

  async getSession(snapshot: SessionTarget): Promise<string | null> {
    return this.sessions.transaction(
      'id' in snapshot ? 'affairs' : 'work',
      async (data) => (await this.binding(data, snapshot))?.current ?? null,
    )
  }

  async bindSession(
    snapshot: ProjectAffairSnapshot,
    root: string,
    conversationId: string,
  ): Promise<void> {
    await this.sessions.transaction('affairs', async (data, claimedElsewhere) => {
      if (await this.options.capabilityBound?.(conversationId))
        throw Error('这个会话已属于自定义能力')
      const entry = (await this.binding(data, snapshot, root, true))!
      if (
        (await claimedElsewhere(conversationId)) ||
        Object.values(data.tasks).some(
          (other) => other !== entry && other.conversationIds.includes(conversationId),
        )
      )
        throw Error('这个会话已属于另一项任务')
      if (!entry.conversationIds.includes(conversationId))
        entry.conversationIds.push(conversationId)
      entry.current = conversationId
    })
  }

  async getAffair(snapshot: HistorySnapshot): Promise<string | null> {
    return this.sessions.transaction(
      'work',
      async (data) => (await this.binding(data, snapshot))?.affairId ?? null,
    )
  }

  withRoot<T>(root: string, operation: () => Promise<T>): Promise<T> {
    return this.access(root, operation)
  }
  private async entryFor(
    conversationId: string,
  ): Promise<{ taskId: string; entry: SessionEntry } | null> {
    return this.sessions.transaction({ conversationId }, async (data) => {
      const matches = Object.values(data.tasks).filter((entry) =>
        entry.conversationIds.includes(conversationId),
      )
      if (matches.length > 1) throw Error('能力任务会话归属冲突')
      const entry = matches[0]
      if (entry) entry.directoryIdentity = verifyTaskRoot(entry)
      return entry ? { taskId: entry.taskId, entry } : null
    })
  }

  referencedConversationIds() {
    return this.sessions.referencedConversationIds()
  }

  async hasConversation(conversationId: string) {
    return !!(await this.entryFor(conversationId))
  }
  async prepareRun(
    input: BindingInput,
  ): Promise<Extract<PreparedRun, { kind: 'affair-discussion' }> | null> {
    const found = await this.entryFor(input.conversationId)
    if (!found) return null
    const { taskId, entry } = found
    if (!input.workspacePath || resolve(input.workspacePath) !== resolve(entry.root))
      throw new Error('这个会话属于另一个项目里的能力任务，请回到那个项目再继续')

    if (!isProjectAffairPath(entry.taskPath)) throw Error('历史工作会话仅供查看，请从文件继续')
    const snapshot = await this.access(entry.root, () =>
      this.affairFiles.read(entry.root, entry.taskPath),
    )
    return projectAffairDiscussion(snapshot, taskId, entry.root, verifyTaskRoot(entry))
  }
  async finishRun(_input: Parameters<ConversationRunBinding['finishRun']>[0]): Promise<void> {}
}
