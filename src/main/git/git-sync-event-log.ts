import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import {
  GIT_SYNC_EVENT_RING_LIMIT,
  GIT_SYNC_HISTORY_LIMIT,
  GIT_SYNC_HISTORY_SECTION,
  formatGitSyncEventLine,
  sanitizeGitSyncMessage,
  type GitSyncEvent,
} from '../../shared/git/git-sync-events'

interface HistoryStore {
  getWorkbenchSnapshot(workspacePath: string): Promise<{ sections: Record<string, unknown> }>
  setSection(workspacePath: string, section: string, value: unknown): Promise<unknown>
}

export type GitSyncEventDraft = Omit<GitSyncEvent, 'id' | 'at' | 'workspace' | 'message'> & {
  message?: string
}

/**
 * 同步排查记录的唯一所有者。进程内环形缓冲供框架诊断报告；每个项目在本机工作台状态里
 * 保留最近 10 条，重启后仍可在项目设置页看到上次为何失败。写入失败不影响同步本身。
 */
export class GitSyncEventLog {
  private ring: GitSyncEvent[] = []
  /** Per project: records are appended one at a time so two at once never lose one. */
  private readonly writes = new Map<string, Promise<void>>()

  constructor(
    private readonly store: HistoryStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async record(workspacePath: string | undefined, draft: GitSyncEventDraft): Promise<GitSyncEvent> {
    const event: GitSyncEvent = {
      ...draft,
      id: randomUUID(),
      at: this.now().toISOString(),
      workspace: workspacePath ? basename(workspacePath) : '-',
      durationMs: Math.max(0, Math.round(draft.durationMs)),
      ...(draft.message ? { message: sanitizeGitSyncMessage(draft.message) } : {}),
    }
    for (const key of Object.keys(event) as Array<keyof GitSyncEvent>)
      if (event[key] === undefined || event[key] === '') delete event[key]
    this.ring.push(event)
    if (this.ring.length > GIT_SYNC_EVENT_RING_LIMIT)
      this.ring = this.ring.slice(-GIT_SYNC_EVENT_RING_LIMIT)
    const level = event.outcome === 'failed' ? 'warn' : 'info'
    console[level](`[GitSync] ${formatGitSyncEventLine(event).slice(2)}`)
    if (workspacePath) {
      const write = (this.writes.get(workspacePath) ?? Promise.resolve()).then(async () => {
        try {
          const previous = await this.list(workspacePath)
          await this.store.setSection(
            workspacePath,
            GIT_SYNC_HISTORY_SECTION,
            [...previous, event].slice(-GIT_SYNC_HISTORY_LIMIT),
          )
        } catch {
          /* the ring buffer still has it */
        }
      })
      this.writes.set(workspacePath, write)
      await write
      if (this.writes.get(workspacePath) === write) this.writes.delete(workspacePath)
    }
    return event
  }

  /** Newest last. Persisted summaries for one project, or the process ring when no path. */
  async list(workspacePath: string | null): Promise<GitSyncEvent[]> {
    if (!workspacePath) return [...this.ring]
    const saved = (await this.store.getWorkbenchSnapshot(workspacePath)).sections[
      GIT_SYNC_HISTORY_SECTION
    ]
    return Array.isArray(saved) ? (saved.filter(isEvent) as GitSyncEvent[]) : []
  }
}

function isEvent(value: unknown): boolean {
  const v = value as Partial<GitSyncEvent> | null
  return Boolean(
    v && typeof v === 'object' && typeof v.at === 'string' && typeof v.outcome === 'string',
  )
}
