import { productName } from '../../../../../package.json'
import { create } from 'zustand'
import type {
  DesktopAliasAction,
  DesktopAliasState,
  PersonalizationResult,
  PersonalizationSaveInput,
  WorkbenchAppearance,
} from '@shared/ipc/personalization'

const DEFAULT_APPEARANCE: WorkbenchAppearance = {
  defaultName: productName,
  resetRevision: 0,
  name: '',
  iconDataUrl: null,
}

interface PersonalizationState {
  /** null＝尚未从主进程读到；启动页据此避免先闪一下默认名称 */
  appearance: WorkbenchAppearance | null
  alias: DesktopAliasState | null
  load: () => Promise<void>
  loadAlias: () => Promise<void>
  save: (input: PersonalizationSaveInput) => Promise<PersonalizationResult>
  createDesktopAlias: (action: DesktopAliasAction) => Promise<PersonalizationResult>
}

/** 主进程个性化状态的只读投影；写入一律走 IPC。 */
export const usePersonalizationStore = create<PersonalizationState>((set, get) => {
  let aliasRequest = 0
  // 重置前的 IPC 响应可能晚于新的外观和 Finder 查询返回。
  const publish = (appearance: WorkbenchAppearance, alias?: DesktopAliasState): void => {
    const previous = get().appearance
    if (previous && appearance.resetRevision < previous.resetRevision) return
    const reset = previous && appearance.resetRevision > previous.resetRevision
    if (reset || alias) aliasRequest++
    set({ appearance, alias: alias ?? (reset ? null : get().alias) })
  }
  const accept = async (
    operation: Promise<PersonalizationResult>,
  ): Promise<PersonalizationResult> => {
    try {
      const result = await operation
      if (result.appearance) publish(result.appearance, result.alias)
      return result
    } catch (error) {
      console.error('[Personalization] 操作失败:', error)
      return { success: false, error: '操作没有完成，请重试' }
    }
  }
  return {
    appearance: null,
    alias: null,
    load: async () => {
      try {
        publish(await window.cclinkStudio.personalization.getAppearance())
      } catch (error) {
        console.warn('[Personalization] 读取失败，使用默认外观:', error)
        set((state) => ({ appearance: state.appearance ?? DEFAULT_APPEARANCE }))
      }
    },
    loadAlias: async () => {
      const request = ++aliasRequest
      try {
        const alias = await window.cclinkStudio.personalization.getDesktopAlias()
        if (request === aliasRequest) set({ alias })
      } catch (error) {
        console.warn('[Personalization] 替身状态读取失败:', error)
      }
    },
    save: (input) => accept(window.cclinkStudio.personalization.save(input)),
    createDesktopAlias: (action) =>
      accept(window.cclinkStudio.personalization.createDesktopAlias(action)),
  }
})
