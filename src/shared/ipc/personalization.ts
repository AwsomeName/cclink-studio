import { defineIpcCall } from './contract'

export const WORKBENCH_NAME_MAX_LENGTH = 40

/** 当前生效的外观；未配置时 name 为空串、iconDataUrl 为 null，界面保持原样。 */
export interface WorkbenchAppearance {
  defaultName: string
  /** 本次运行中实际恢复所有设置的次数，重置前的编辑草稿随之失效。 */
  resetRevision: number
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
  /** 原替身上次同步的基础名，区别于 Finder 自定义文件名。 */
  appliedName?: string
}

export type WorkbenchIconChange =
  | { kind: 'keep' }
  | { kind: 'default' }
  | { kind: 'draft'; draftId: string }

export type DesktopAliasAction = 'create' | 'update'

export interface PersonalizationSaveInput {
  /** 编辑时看到的重置次数，未传时仅在首次重置前有效。 */
  resetRevision?: number
  /** 只有显式创建允许补建。普通保存只同步已有替身。 */
  aliasAction?: DesktopAliasAction
  name: string
  icon: WorkbenchIconChange
}

export interface PersonalizationResult {
  success: boolean
  error?: string
  /** 设置已保存，原生外观或替身同步仍有问题 */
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
  /** 更新时找不到原件就停止，不自动创建。 */
  createDesktopAlias(action: DesktopAliasAction): Promise<PersonalizationResult>
  revealDesktopAlias(): Promise<PersonalizationResult>
}

export const personalizationIpc = {
  getAppearance: defineIpcCall<[], WorkbenchAppearance>('personalization:getAppearance'),
  getDesktopAlias: defineIpcCall<[], DesktopAliasState>('personalization:getDesktopAlias'),
  chooseIcon: defineIpcCall<[], WorkbenchIconChoice>('personalization:chooseIcon'),
  save: defineIpcCall<[PersonalizationSaveInput], PersonalizationResult>('personalization:save'),
  createDesktopAlias: defineIpcCall<[DesktopAliasAction], PersonalizationResult>(
    'personalization:createDesktopAlias',
  ),
  revealDesktopAlias: defineIpcCall<[], PersonalizationResult>(
    'personalization:revealDesktopAlias',
  ),
} as const
