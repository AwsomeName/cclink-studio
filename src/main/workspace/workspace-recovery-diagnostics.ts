import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  WorkspaceRecoveryTraceEntry,
  WorkspaceRecoveryTraceSnapshot,
} from '../../shared/ipc/workspace-state'
import { replaceFileFrom } from '../runtime/protected-folder'

interface WorkspaceRecoveryTraceFile {
  version: 1
  droppedCount: number
  entries: WorkspaceRecoveryTraceEntry[]
}

const MAX_TRACE_ENTRIES = 500

export type WorkspaceRecoveryTraceInput = Omit<
  WorkspaceRecoveryTraceEntry,
  'timestamp' | 'appVersion'
>

/**
 * 跨重启保留的工作台恢复轨迹。只接收结构统计和不可逆引用，不接收正文、路径或 Session ID。
 */
export class WorkspaceRecoveryDiagnostics {
  private entries: WorkspaceRecoveryTraceEntry[] = []
  private droppedCount = 0
  private documentStatus: WorkspaceRecoveryTraceSnapshot['documentStatus'] = 'pending'
  private saveQueue: Promise<void> = Promise.resolve()
  private documentWriting = false
  private documentOutdated = false

  constructor(
    private readonly filePath: string,
    private readonly documentFilePath: string,
    private readonly appVersion: string,
  ) {}

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(
        await readFile(this.filePath, 'utf-8'),
      ) as Partial<WorkspaceRecoveryTraceFile>
      if (parsed.version !== 1 || !Array.isArray(parsed.entries)) return
      this.entries = parsed.entries.slice(-MAX_TRACE_ENTRIES)
      this.droppedCount = Math.max(0, Number(parsed.droppedCount) || 0)
      if (parsed.entries.length > MAX_TRACE_ENTRIES) {
        this.droppedCount += parsed.entries.length - MAX_TRACE_ENTRIES
      }
    } catch {
      // 诊断轨迹损坏或不存在不能阻断工作台状态恢复。
    }
  }

  record(input: WorkspaceRecoveryTraceInput): void {
    this.entries.push({
      ...input,
      timestamp: new Date().toISOString(),
      appVersion: this.appVersion,
    })
    if (this.entries.length > MAX_TRACE_ENTRIES) {
      const overflow = this.entries.length - MAX_TRACE_ENTRIES
      this.entries = this.entries.slice(overflow)
      this.droppedCount += overflow
    }
    // A background write can fail before the next record or flush observes it.
    this.saveQueue = this.saveQueue
      .then(() => this.saveTraceFile())
      .catch((error: unknown) => {
        const code = String((error as NodeJS.ErrnoException | null)?.code ?? 'unknown')
        console.warn(`[WorkspaceRecoveryDiagnostics] 恢复轨迹写入失败: ${code}`)
      })
    this.updateDocument()
  }

  /**
   * 只等应用自己目录里的记录。“文稿”副本不在其中：新装应用首次写“文稿”时，
   * macOS 可能把写入挂起很久（例如等用户回答权限询问），启动、切换项目和退出都不能等它。
   */
  async flush(): Promise<void> {
    await this.saveQueue
  }

  getSnapshot(): WorkspaceRecoveryTraceSnapshot {
    return {
      filePath: this.filePath,
      documentFilePath: this.documentFilePath,
      documentStatus: this.documentStatus,
      retainedEntries: this.entries.length,
      droppedCount: this.droppedCount,
      entries: [...this.entries],
    }
  }

  /** 后台更新“文稿”副本，同时只写一份；写入期间的新记录合并到下一次，内容总是由完整记录重新生成。 */
  private updateDocument(): void {
    this.documentOutdated = true
    if (this.documentWriting) return
    this.documentWriting = true
    void this.writeOutdatedDocument()
  }

  private async writeOutdatedDocument(): Promise<void> {
    while (this.documentOutdated) {
      this.documentOutdated = false
      try {
        await this.saveDocumentFile()
        this.documentStatus = 'ok'
      } catch (error) {
        this.documentStatus = 'unavailable'
        const errorCode = String((error as { code?: unknown } | null)?.code ?? 'unknown')
        console.warn(`[WorkspaceRecoveryDiagnostics] 固定诊断文档写入失败: ${errorCode}`)
      }
    }
    this.documentWriting = false
  }

  private async saveTraceFile(): Promise<void> {
    const tempPath = `${this.filePath}.tmp`
    const payload: WorkspaceRecoveryTraceFile = {
      version: 1,
      droppedCount: this.droppedCount,
      entries: this.entries,
    }
    await mkdir(dirname(this.filePath), { recursive: true })
    await writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf-8')
    await rename(tempPath, this.filePath)
  }

  private async saveDocumentFile(): Promise<void> {
    const content = formatWorkspaceRecoveryDocument(this.entries, this.droppedCount)
    if (process.platform !== 'win32') {
      const draft = `${this.filePath}.document.md`
      await mkdir(dirname(draft), { recursive: true })
      await writeFile(draft, content, 'utf-8')
      await replaceFileFrom(draft, this.documentFilePath)
      return
    }
    const tempPath = `${this.documentFilePath}.tmp`
    await mkdir(dirname(this.documentFilePath), { recursive: true })
    await writeFile(tempPath, content, 'utf-8')
    await rename(tempPath, this.documentFilePath)
  }
}

function formatWorkspaceRecoveryDocument(
  entries: WorkspaceRecoveryTraceEntry[],
  droppedCount: number,
): string {
  const lines = [
    '# CCLink Studio 会话恢复日志',
    '',
    '> 本文件由 CCLink Studio 自动维护，更新或重装应用时不会主动删除。',
    '> 只记录数量、状态和不可逆哈希，不记录对话正文、项目路径、会话 ID 或 Session ID。',
    '',
    `- 更新时间：${new Date().toISOString()}`,
    `- 当前保留：${entries.length}`,
    `- 已滚动删除旧记录：${droppedCount}`,
    '',
    '## 最近事件',
  ]

  if (entries.length === 0) {
    lines.push('', '- 暂无记录')
    return `${lines.join('\n')}\n`
  }

  for (const entry of entries) {
    const summary = entry.summary
      ? `会话=${entry.summary.storedConversationCount}/${entry.summary.orderedConversationCount} 消息=${entry.summary.messageCount} 字符=${entry.summary.textCharacterCount} session=${entry.summary.sessionBackedConversationCount} active=${entry.summary.activeConversationPresent}`
      : '无会话摘要'
    const previous = entry.previousSummary
      ? ` previous=会话${entry.previousSummary.storedConversationCount}/${entry.previousSummary.orderedConversationCount},消息${entry.previousSummary.messageCount},字符${entry.previousSummary.textCharacterCount}`
      : ''
    lines.push(
      '',
      `- ${entry.timestamp} · v${entry.appVersion} · ${entry.event}/${entry.outcome} · workspace=${entry.workspaceRef ?? 'global'} owner=${entry.ownerRef ?? 'none'} source=${entry.source ?? 'none'} primary=${entry.primaryStatus ?? 'n/a'} backup=${entry.backupStatus ?? 'n/a'} · ${summary}${previous}`,
    )
  }

  return `${lines.join('\n')}\n`
}

export function createWorkspaceRecoveryRef(value: string | null | undefined): string | null {
  if (!value) return null
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}
