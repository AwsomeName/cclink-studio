import { defineIpcCall } from './contract'

export const WORKBENCH_NAME_MAX_LENGTH = 40

/** 当前生效的外观；未配置时 name 为空串、iconDataUrl 为 null，界面保持原样。 */
export interface WorkbenchAppearance {
  name: string
  iconDataUrl: string | null
}

/**
 * none＝没有创建过；synced＝与当前名称、图标、应用位置一致；
 * outdated＝替身还在但尚未同步；missing＝用户已删除或移到废纸篓。
 */
export type DesktopAliasStatus = 'none' | 'synced' | 'outdated' | 'missing'

export interface DesktopAliasState {
  supported: boolean
  /** 不支持时给用户看的原因 */
  reason?: string
  status: DesktopAliasStatus
  fileName?: string
}

export type WorkbenchIconChange =
  | { kind: 'keep' }
  | { kind: 'default' }
  | { kind: 'draft'; draftId: string }

export interface PersonalizationSaveInput {
  name: string
  icon: WorkbenchIconChange
}

export interface PersonalizationResult {
  success: boolean
  error?: string
  /** 设置已保存，但替身没有同步成功 */
  warning?: string
  appearance?: WorkbenchAppearance
  alias?: DesktopAliasState
}

export interface WorkbenchIconChoice {
  success: boolean
  error?: string
  canceled?: boolean
  draftId?: string
  previewDataUrl?: string
}

export interface PersonalizationApiContract {
  getAppearance(): Promise<WorkbenchAppearance>
  getDesktopAlias(): Promise<DesktopAliasState>
  chooseIcon(): Promise<WorkbenchIconChoice>
  save(input: PersonalizationSaveInput): Promise<PersonalizationResult>
  /** 创建桌面替身；已有替身时更新原来那一个，不重复创建 */
  createDesktopAlias(): Promise<PersonalizationResult>
  revealDesktopAlias(): Promise<PersonalizationResult>
}

export const personalizationIpc = {
  getAppearance: defineIpcCall<[], WorkbenchAppearance>('personalization:getAppearance'),
  getDesktopAlias: defineIpcCall<[], DesktopAliasState>('personalization:getDesktopAlias'),
  chooseIcon: defineIpcCall<[], WorkbenchIconChoice>('personalization:chooseIcon'),
  save: defineIpcCall<[PersonalizationSaveInput], PersonalizationResult>('personalization:save'),
  createDesktopAlias: defineIpcCall<[], PersonalizationResult>(
    'personalization:createDesktopAlias',
  ),
  revealDesktopAlias: defineIpcCall<[], PersonalizationResult>(
    'personalization:revealDesktopAlias',
  ),
} as const
