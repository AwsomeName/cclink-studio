import type { PublicationPageReading } from '@shared/ipc/publication-metrics'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import {
  describePageReading,
  foldOperations,
  operationsDir,
  pageCommentsToAppend,
  parseOperationEvent,
  type OperationEvent,
  type OperationState,
  type PageReadOutcome,
} from './company-operations-model'

type NewEvent = OperationEvent extends infer E
  ? E extends { id: string; at: string }
    ? Omit<E, 'id' | 'at'>
    : never
  : never

export async function loadOperations(
  workspacePath: string,
  publicationId: string,
): Promise<OperationState> {
  const dir = operationsDir(workspacePath, publicationId)
  let entries: Array<{ name: string; path: string; type: string }> = []
  try {
    entries = await window.cclinkStudio.fs.readDir(dir)
  } catch {
    return foldOperations([]) // directory not created yet
  }
  const events: OperationEvent[] = []
  for (const entry of entries) {
    if (entry.type !== 'file' || !entry.name.endsWith('.json')) continue
    try {
      const file = await window.cclinkStudio.fs.readFile(entry.path)
      if (file.encoding !== 'utf-8') continue
      const event = parseOperationEvent(file.content)
      if (event) events.push(event)
    } catch {
      /* unreadable event is skipped, never fabricated */
    }
  }
  return foldOperations(events)
}

/** Appends one event file; exclusive creation (expectedHash null) means nothing is overwritten. */
export async function appendOperation(
  workspacePath: string,
  publicationId: string,
  event: NewEvent,
): Promise<void> {
  const at = new Date().toISOString()
  const id = crypto.randomUUID()
  const dir = operationsDir(workspacePath, publicationId)
  await window.cclinkStudio.fs.mkdir(dir) // recursive, idempotent
  const result = await window.cclinkStudio.fs.saveTextDocument({
    filePath: `${dir}/${at.replace(/[:.]/gu, '-')}-${id}.json`,
    content: JSON.stringify({ ...event, id, at }),
    expectedHash: null,
  })
  if (result.status !== 'saved') throw new Error('运营记录保存冲突，请重试')
}

/**
 * 把一次作品页读取写成运营记录：一条 page 来源的指标，加上新出现或内容变化的页面评论。
 * 已有评论的回复草稿和确认状态不受影响。返回新增或更新的评论数。
 */
export async function recordPageReading(
  workspacePath: string,
  publicationId: string,
  reading: PublicationPageReading,
): Promise<number> {
  const current = await loadOperations(workspacePath, publicationId)
  const m = reading.metrics
  await appendOperation(workspacePath, publicationId, {
    type: 'metrics',
    source: 'page',
    readAt: reading.readAt,
    approx: (['views', 'likes', 'favorites', 'comments'] as const).filter(
      (key) => m[key]?.approximate,
    ),
    views: m.views?.value ?? null,
    likes: m.likes?.value ?? null,
    favorites: m.favorites?.value ?? null,
    comments: m.comments?.value ?? null,
  })
  const fresh = pageCommentsToAppend(current.comments, reading.comments)
  for (const comment of fresh)
    await appendOperation(workspacePath, publicationId, {
      type: 'comment',
      source: 'page',
      commentId: comment.commentId,
      author: comment.author,
      text: comment.text,
    })
  return fresh.length
}

/**
 * 「从作品页读取」「全部更新」和自动更新共用的唯一入口：主进程读页面，读到了才写记录。
 * 登录页、验证页、404、不认识的页面都直接返回失败，不写任何记录。
 */
export async function readFromPageAndRecord(
  workspaceRef: LocalWorkspaceRef,
  publicationId: string,
): Promise<PageReadOutcome> {
  let result: Awaited<ReturnType<typeof window.cclinkStudio.publicationMetrics.readFromPage>>
  try {
    result = await window.cclinkStudio.publicationMetrics.readFromPage({
      workspaceRef,
      affairId: publicationId,
    })
  } catch (reason) {
    return { kind: 'failed', message: reason instanceof Error ? reason.message : '读取失败' }
  }
  if (!result.success)
    return {
      kind: result.error.code === 'UNSUPPORTED_PLATFORM' ? 'unsupported' : 'failed',
      message: result.error.message,
    }
  try {
    const added = await recordPageReading(workspaceRef.path, publicationId, result.data)
    return describePageReading(result.data, added)
  } catch (reason) {
    return {
      kind: 'failed',
      message: '已读到数据，但写入运营记录失败：' + (reason instanceof Error ? reason.message : ''),
    }
  }
}
