import { useTabStore } from '../../stores/tab-store'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'
import type { ClosedTabBatch } from './recently-closed-model'

/**
 * 未保存登录环境（网站账号草稿）的保留规则：
 * 只要还有打开的 Tab 在用，或“最近关闭”里还有记录引用它，就不清理；
 * 记录被恢复、清空或因超出上限被挤掉后，若已无人使用，再清理它的 Cookie。
 */

/** 记录里引用到的登录环境：draftId → 引用它的原 Tab ID（清理接口需要一个 Tab ID）。 */
export function referencedDrafts(batches: ClosedTabBatch[]): Map<string, string> {
  const drafts = new Map<string, string>()
  for (const batch of batches) {
    for (const entry of batch.entries) {
      const draftId = entry.webResourceDraftRef?.draftId
      if (draftId && !drafts.has(draftId)) drafts.set(draftId, entry.id)
    }
  }
  return drafts
}

export function draftHasOpenTab(draftId: string): boolean {
  return useTabStore
    .getState()
    .tabs.some((tab) => tab.type === 'browser' && tab.webResourceDraftRef?.draftId === draftId)
}

/** 清理不再被任何 Tab 或记录使用的登录环境。 */
export function releaseUnusedDrafts(
  candidates: Map<string, string>,
  stillReferenced: Map<string, string>,
  workspaceKey: string | null,
): void {
  if (!workspaceKey) return
  for (const [draftId, tabId] of candidates) {
    if (stillReferenced.has(draftId) || draftHasOpenTab(draftId)) continue
    void window.cclinkStudio.webResources
      .cancelDraft({ workspaceRef: { kind: 'local', path: workspaceKey }, draftId, tabId })
      .then((result) => {
        // 草稿已被保存成账号或已清理时找不到记录，无需处理。
        if (!result.success && result.error.code !== 'DRAFT_NOT_FOUND') {
          throw new Error(result.error.message)
        }
      })
      .catch((error: unknown) =>
        recordRendererDiagnosticLog('warn', [
          '[TabClose] 清理未保存登录环境失败',
          { message: error instanceof Error ? error.message : String(error) },
        ]),
      )
  }
}

/** 从前后两份记录算出被移出的登录环境。 */
export function droppedDrafts(
  before: ClosedTabBatch[],
  after: ClosedTabBatch[],
): { dropped: Map<string, string>; remaining: Map<string, string> } {
  const previous = referencedDrafts(before)
  const remaining = referencedDrafts(after)
  const dropped = new Map([...previous].filter(([draftId]) => !remaining.has(draftId)))
  return { dropped, remaining }
}
