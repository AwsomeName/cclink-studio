import { create } from 'zustand'
import type { OwnerProfile } from '@shared/owner/profile'
import { useDescriptionDrafts } from './owner-description-drafts'

// Window-only edits, keyed by the immutable project-bound Bot id. Never mirror saved settings here.
type Edits = {
  identity: Pick<OwnerProfile, 'name' | 'avatar' | 'roleRef' | 'duty'>
  webLimit: string
  writableSubdirs: string
  rule: string
}
export const useBotEdits = create<Record<string, Partial<Edits>>>(() => ({}))
// Profile and permission updates both write the complete profile. Keep the in-flight
// guard outside the section components so navigating between them cannot reset it.
export const useBotSaveState = create<Record<string, { busy: boolean; error?: string }>>(() => ({}))
export async function saveBotSettings(id: string, work: () => Promise<void>) {
  if (useBotSaveState.getState()[id]?.busy) return
  useBotSaveState.setState({ [id]: { busy: true } })
  try {
    await work()
    useBotSaveState.setState({ [id]: { busy: false } })
  } catch (e) {
    useBotSaveState.setState({
      [id]: { busy: false, error: e instanceof Error ? e.message : String(e) },
    })
  }
}

export function setBotEdit<K extends keyof Edits>(id: string, key: K, value: Edits[K] | undefined) {
  useBotEdits.setState((state) => {
    const edits = { ...state[id] }
    if (value === undefined) delete edits[key]
    else edits[key] = value
    return { [id]: edits }
  })
}
export function forgetBotEdits(id: string) {
  useBotEdits.setState({ [id]: {} })
  useBotSaveState.setState({ [id]: { busy: false } })
  useDescriptionDrafts.setState((s) => {
    const byOwner = { ...s.byOwner }
    delete byOwner[id]
    return { byOwner }
  })
}

export async function confirmBotPageClose(
  id: string,
  reason: 'close' | 'delete' = 'close',
): Promise<boolean> {
  const description = useDescriptionDrafts.getState().byOwner[id]
  const edits = useBotEdits.getState()[id]
  const dirty = description?.base && description.draft !== description.base.content
  const fields = Object.keys(edits ?? {}).length
  if (useBotSaveState.getState()[id]?.busy || (dirty && description.busy)) return false
  if (!dirty && !fields) return true
  const canSave = dirty && !description.busy && !description.conflict && !fields
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: reason === 'delete' ? '删除 Bot' : '关闭 Bot 主页',
    message: '还有未保存的 Bot 设置。',
    detail: canSave
      ? '保存工作说明后关闭，或放弃本次修改。'
      : '返回主页逐项核对和保存，或放弃尚未保存的修改。',
    buttons: canSave ? ['继续编辑', '放弃修改', '保存说明并关闭'] : ['继续编辑', '放弃修改'],
    defaultId: 0,
    cancelId: 0,
  })
  if (
    description !== useDescriptionDrafts.getState().byOwner[id] ||
    edits !== useBotEdits.getState()[id]
  )
    return false
  if (response === 1) {
    // Deletion rechecks blockers in main. Discard only after a successful delete.
    if (reason === 'close') forgetBotEdits(id)
    return true
  }
  if (response === 2 && canSave && description.base) {
    await useDescriptionDrafts.getState().save(id, description.base.hash)
    return (
      !!useDescriptionDrafts.getState().byOwner[id]?.saved && edits === useBotEdits.getState()[id]
    )
  }
  return false
}
