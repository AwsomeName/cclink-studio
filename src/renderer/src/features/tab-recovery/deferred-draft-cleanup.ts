import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'

/** 批量关闭后的撤销窗口；未保存登录环境在此期间保留，撤销时登录状态仍在。 */
export const TAB_CLOSE_UNDO_WINDOW_MS = 10_000
const CLEANUP_GRACE_MS = 1_000

interface PendingCleanup {
  timer: ReturnType<typeof setTimeout>
  workspaceRef: WorkspaceRef
  tabId: string
}

const pending = new Map<string, PendingCleanup>()

function draftHasOpenTab(draftId: string): boolean {
  return useTabStore
    .getState()
    .tabs.some((tab) => tab.type === 'browser' && tab.webResourceDraftRef?.draftId === draftId)
}

async function runCleanup(draftId: string): Promise<void> {
  const entry = pending.get(draftId)
  if (!entry) return
  pending.delete(draftId)
  // 撤销或重新打开已经让该登录环境重新被 Tab 使用时，不再清理。
  if (draftHasOpenTab(draftId)) return
  try {
    const result = await window.cclinkStudio.webResources.cancelDraft({
      workspaceRef: entry.workspaceRef,
      draftId,
      tabId: entry.tabId,
    })
    if (!result.success) throw new Error(result.error.message)
  } catch (error) {
    recordRendererDiagnosticLog('warn', [
      '[TabClose] 延迟清理未保存登录环境失败',
      { message: error instanceof Error ? error.message : String(error) },
    ])
  }
}

/** 最后一个使用该登录环境的 Tab 已关闭：撤销窗口结束后再清理。 */
export function scheduleDraftCleanup(
  draftId: string,
  workspaceRef: WorkspaceRef,
  tabId: string,
): void {
  const existing = pending.get(draftId)
  if (existing) clearTimeout(existing.timer)
  const timer = setTimeout(
    () => void runCleanup(draftId),
    TAB_CLOSE_UNDO_WINDOW_MS + CLEANUP_GRACE_MS,
  )
  pending.set(draftId, { timer, workspaceRef, tabId })
}

/** 登录环境仍可使用：有 Tab 正在用，或正处于撤销窗口内等待清理。 */
export function isDraftAlive(draftId: string): boolean {
  return pending.has(draftId) || draftHasOpenTab(draftId)
}

/** 恢复 Tab 前调用，取消该登录环境的延迟清理。 */
export function keepDraftAlive(draftId: string): void {
  const entry = pending.get(draftId)
  if (!entry) return
  clearTimeout(entry.timer)
  pending.delete(draftId)
}
