import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  DesktopAliasAction,
  DesktopAliasState,
  PersonalizationResult,
  PersonalizationSaveInput,
  WorkbenchAppearance,
} from '../../shared/ipc/personalization'
import type { AliasLocation, FinderAliasAdapter } from './finder-alias'
import {
  aliasFileName,
  aliasFileNameCandidate,
  normalizeWorkbenchName,
  WORKBENCH_ICON_FILE_PATTERN,
} from '../../shared/workbench-name'

const MAX_NAME_ATTEMPTS = 50
const RECORD_UNAVAILABLE =
  '无法读取本机的桌面替身记录。请检查文件权限或恢复 desktop-alias.json 后重新打开外观设置。'

class AliasRecordError extends Error {}

interface WorkbenchIcon {
  file: string
  png: Buffer
  dataUrl: string
}

interface AliasRecord extends AliasLocation {
  /** 已登记目标路径和归属，尚未拿到最终书签。 */
  placementPending?: boolean
  /** 上次同步时由 Studio 决定的名称；用户自己在 Finder 里改的名不在此记录 */
  appliedName: string
  appliedIconFile: string
}

export interface PersonalizationSettingsPort {
  getAll(): { workbenchName: string; workbenchIconFile: string }
  saveWorkbenchAppearance(name: string, iconFile: string): Promise<unknown>
}

export interface PersonalizationServiceOptions {
  settings: PersonalizationSettingsPort
  /** userData/personalization */
  directory: string
  desktopDirectory: string
  defaultName: string
  /** 当前运行的 .app；开发模式或非 macOS 为 null */
  appBundlePath: string | null
  aliasUnsupportedReason: string | null
  alias: FinderAliasAdapter
  renderIcon(sourcePath: string): Promise<Buffer>
  toDataUrl(png: Buffer): string
  /** 把名称和图标应用到窗口标题与运行时 Dock */
  apply(appearance: { name: string; iconPng: Buffer | null }): void
  /** 仅 macOS 安装版。插件只读固定图片，通知不携带图片和路径。 */
  dockTile?: { resize(png: Buffer): Buffer; notify(): void }
}

/** 工作台名称、图标与桌面替身的唯一所有者；名称和图标文件名存放在 settings.json。 */
export class PersonalizationService {
  private icon: WorkbenchIcon | null = null
  private draft: { id: string; icon: WorkbenchIcon } | null = null
  private resetRevision = 0
  /** 名称、图标的写入 */
  private settingsQueue: Promise<unknown> = Promise.resolve()
  /** 替身操作单独排队：macOS 询问桌面权限时会一直等用户回答，不能堵住设置保存 */
  private aliasQueue: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: PersonalizationServiceOptions) {}

  /** 启动时调用；图标丢失或损坏时退回默认图标，不影响启动。 */
  async load(): Promise<string | undefined> {
    const file = this.options.settings.getAll().workbenchIconFile
    this.icon = null
    if (file) {
      try {
        const png = await readFile(this.iconPath(file))
        this.icon = { file, png, dataUrl: this.options.toDataUrl(png) }
      } catch (error) {
        console.warn('[Personalization] 自定义图标读取失败，使用默认图标:', error)
      }
    }
    return this.syncDockTile()
  }

  /** 启动、保存成功及重置共用。插件缓存可随时重建，不能影响工作台或替身。 */
  private async syncDockTile(): Promise<string | undefined> {
    const dock = this.options.dockTile
    if (!dock) return
    const path = this.iconPath('dock.png')
    let failed = false
    try {
      if (this.icon) {
        const png = dock.resize(this.icon.png)
        if (!png.length || png.length > 2 * 1024 * 1024) throw new Error('Dock 图标大小异常')
        await this.writeAtomically(path, png)
      } else {
        await rm(path, { force: true })
      }
    } catch (error) {
      console.warn('[Personalization] 固定 Dock 图标写入失败:', error)
      failed = true
      // 新图写入失败时尽量避免继续展示上一次的图片。
      await unlink(path).catch(() => undefined)
    }
    try {
      dock.notify()
    } catch (error) {
      console.warn('[Personalization] 固定 Dock 图标刷新通知失败:', error)
      failed = true
    }
    if (failed) return '固定在 Dock 的图标可能仍显示旧图片。请检查文件权限后重新打开 Studio。'
  }

  getAppearance(): WorkbenchAppearance {
    return {
      defaultName: this.options.defaultName,
      resetRevision: this.resetRevision,
      name: this.options.settings.getAll().workbenchName,
      iconDataUrl: this.icon?.dataUrl ?? null,
    }
  }

  /** 重新应用到当前窗口和 Dock（启动、窗口重建时调用）。 */
  applyAppearance(): string | undefined {
    try {
      this.options.apply({
        name: this.options.settings.getAll().workbenchName,
        iconPng: this.icon?.png ?? null,
      })
    } catch (error) {
      console.warn('[Personalization] 窗口标题或 Dock 刷新失败:', error)
      return '窗口标题或 Dock 图标未能刷新，请重新打开 Studio。'
    }
  }

  async prepareIcon(sourcePath: string): Promise<{ draftId: string; previewDataUrl: string }> {
    const revision = this.resetRevision
    const png = await this.options.renderIcon(sourcePath)
    if (revision !== this.resetRevision) throw new Error('工作台已恢复默认，请重新选择图片')
    const previewDataUrl = this.options.toDataUrl(png)
    const file = `icon-${createHash('sha256').update(png).digest('hex').slice(0, 16)}.png`
    this.draft = { id: randomUUID(), icon: { file, png, dataUrl: previewDataUrl } }
    return { draftId: this.draft.id, previewDataUrl }
  }

  async save(input: PersonalizationSaveInput): Promise<PersonalizationResult> {
    const revision = input.resetRevision ?? 0
    const saved = await this.enqueueSettings(async () => {
      if (revision !== this.resetRevision) return this.superseded()
      const name = normalizeWorkbenchName(input.name)
      const draft = this.draft
      let icon = this.icon
      if (input.icon.kind === 'default') {
        icon = null
      } else if (input.icon.kind === 'draft') {
        if (draft?.id !== input.icon.draftId)
          return { success: false, error: '所选图片已失效，请重新选择' } as const
        icon = draft.icon
        await this.writeAtomically(this.iconPath(icon.file), icon.png)
      }
      await this.options.settings.saveWorkbenchAppearance(
        name === this.options.defaultName ? '' : name,
        icon?.file ?? '',
      )
      if (this.draft === draft) this.draft = null
      // 直接使用已验证的预览，持久化成功后不再重新解码图片。
      this.icon = icon
      const warnings = [this.applyAppearance(), await this.syncDockTile()]
      return { success: true, warning: warnings.filter(Boolean).join(' ') } as const
    })
    if (!saved.success) return saved
    const result = await this.syncAfterChange(input.aliasAction, revision)
    if (revision !== this.resetRevision) return this.superseded()
    if (!saved.warning) return result
    const message = result.warning ?? '工作台设置已保存'
    return { ...result, warning: `${message}。${saved.warning}` }
  }

  /**
   * 把重置落盘和保存外观放进同一队列，落盘失败时保留当前外观和草稿。
   * 替身在后台更新：它可能在等用户回答桌面权限，不能挡住其余设置的恢复。
   */
  async handleSettingsReset<T>(
    reset: () => Promise<T>,
  ): Promise<{ settings: T; warning?: string }> {
    const result = await this.enqueueSettings(async () => {
      const settings = await reset()
      this.resetRevision++
      this.draft = null
      const warnings = [await this.load(), this.applyAppearance()].filter(Boolean)
      return {
        settings,
        warning: warnings.length ? '设置已恢复默认。' + warnings.join(' ') : undefined,
      }
    })
    void this.syncAfterChange().catch((error) =>
      console.warn('[Personalization] 恢复默认后的清理失败:', error),
    )
    return result
  }

  getDesktopAlias(): Promise<DesktopAliasState> {
    return this.enqueueAlias(() => this.aliasState())
  }

  createDesktopAlias(action: DesktopAliasAction = 'create'): Promise<PersonalizationResult> {
    const revision = this.resetRevision
    return this.enqueueAlias(async () => {
      if (revision !== this.resetRevision) return this.superseded()
      const { appBundlePath, aliasUnsupportedReason } = this.options
      if (!appBundlePath || aliasUnsupportedReason)
        return { success: false, error: aliasUnsupportedReason ?? '当前环境不支持桌面替身' }
      const error = await this.applyAlias(action)
      return this.result(error ? { success: false, error } : { success: true }, revision)
    })
  }

  /** 返回替身当前位置，供 Finder 中显示。 */
  locateDesktopAlias(): Promise<string | null> {
    return this.enqueueAlias(async () => {
      const record = await this.readRecord()
      return record ? this.options.alias.find(record) : null
    })
  }

  /** 启动时自检：应用被移动或更新后替身失效时自动修复；用户删掉的不会重新创建。 */
  repairDesktopAlias(): Promise<void> {
    return this.enqueueAlias(async () => {
      if (!this.options.appBundlePath || this.options.aliasUnsupportedReason) return
      if ((await this.aliasState()).status === 'outdated') await this.applyAlias()
    })
  }

  /** 在替身队列内重新核对原件。普通保存与更新重试都不能补建。 */
  private async applyAlias(action?: DesktopAliasAction): Promise<string | undefined> {
    const { appBundlePath, aliasUnsupportedReason } = this.options
    if (!appBundlePath || aliasUnsupportedReason)
      return action ? (aliasUnsupportedReason ?? '当前环境不支持桌面替身') : undefined
    // Finder 可能长时间等待授权。每次准备修改桌面时都要确认操作仍然有效。
    const revision = this.resetRevision
    const assertCurrent = (): void => {
      if (revision !== this.resetRevision) throw new Error('设置已恢复默认，替身操作已失效')
    }
    try {
      if (await this.syncAlias(assertCurrent)) return
      assertCurrent()
      if (action === 'update') return '没有找到原替身，可重新创建'
      if (action === 'create') await this.createAlias(appBundlePath, assertCurrent)
    } catch (error) {
      if (revision !== this.resetRevision) return
      console.warn('[Personalization] 桌面替身操作失败:', error)
      return aliasError(error)
    }
  }

  private syncAfterChange(
    action?: DesktopAliasAction,
    revision = this.resetRevision,
  ): Promise<PersonalizationResult> {
    return this.enqueueAlias(async () => {
      if (revision !== this.resetRevision) return this.superseded()
      const error = await this.applyAlias(action)
      // 放在替身更新之后：更新过程还要读取图标文件。
      await this.enqueueSettings(() => this.removeUnusedIcons())
      const result = await this.result({ success: true }, revision)
      if (!result.success || !error) return result
      const incomplete =
        action === 'create' && result.alias?.status !== 'outdated' ? '未创建' : '未完成同步'
      return { ...result, warning: `工作台设置已保存，但替身${incomplete}：${error}` }
    })
  }

  private superseded() {
    return {
      success: false,
      error: '设置已恢复默认，原操作已失效。',
      appearance: this.getAppearance(),
    } as const
  }

  private async result(
    base: { success: boolean; error?: string },
    revision: number,
  ): Promise<PersonalizationResult> {
    if (revision !== this.resetRevision) return this.superseded()
    const alias = await this.aliasState()
    if (revision !== this.resetRevision) return this.superseded()
    return { ...base, appearance: this.getAppearance(), alias }
  }

  private async aliasState(): Promise<DesktopAliasState> {
    const { appBundlePath, aliasUnsupportedReason, alias } = this.options
    if (!appBundlePath || aliasUnsupportedReason)
      return {
        supported: false,
        reason: aliasUnsupportedReason ?? '当前环境不支持桌面替身',
        status: 'none',
      }
    let record: AliasRecord | null
    try {
      record = await this.readRecord()
    } catch (error) {
      console.warn('[Personalization] 替身记录不可用:', error)
      return { supported: false, status: 'none', reason: RECORD_UNAVAILABLE }
    }
    if (!record) return { supported: true, status: 'none' }
    try {
      const path = await alias.find(record)
      if (!path) return { supported: true, status: record.placementPending ? 'none' : 'missing' }
      const current =
        !record.placementPending &&
        record.appliedName === this.desiredAliasName() &&
        record.appliedIconFile === this.loadedIconFile &&
        (await alias.target(path)) === appBundlePath
      return {
        supported: true,
        status: current ? 'synced' : 'outdated',
        fileName: basename(path),
        appliedName: record.appliedName,
      }
    } catch (error) {
      console.warn('[Personalization] 桌面替身状态读取失败:', error)
      return {
        supported: true,
        status: 'outdated',
        fileName: basename(record.path),
        appliedName: record.appliedName,
      }
    }
  }

  private async createAlias(app: string, assertCurrent: () => void): Promise<void> {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    assertCurrent()
    const name = this.desiredAliasName()
    const iconFile = this.loadedIconFile
    const location = await this.options.alias.create({
      app,
      iconPath: iconFile ? this.iconPath(iconFile) : null,
      candidates: candidatePaths(this.options.desktopDirectory, name),
      workDirectory: this.options.directory,
      // 移动成功而最终写入中断时，仍可凭归属标记找回原件并补齐书签。
      beforePlace: async (pending) => {
        assertCurrent()
        await this.writeRecord({
          ...pending,
          placementPending: true,
          appliedName: name,
          appliedIconFile: iconFile,
        })
        assertCurrent()
      },
    })
    await this.writeRecord({
      ...location,
      appliedName: name,
      appliedIconFile: iconFile,
    })
  }

  /** 更新已有替身；没有可更新的替身时返回 false。 */
  private async syncAlias(assertCurrent: () => void): Promise<boolean> {
    const record = await this.readRecord()
    if (!record) return false
    const { alias, appBundlePath } = this.options
    const path = await alias.find(record)
    if (!path || !appBundlePath) return false
    assertCurrent()
    const retarget = (await alias.target(path)) !== appBundlePath
    assertCurrent()
    const name = this.desiredAliasName()
    const iconFile = this.loadedIconFile
    const location = await alias.update({
      location: { id: record.id, reference: record.reference, path },
      app: appBundlePath,
      retarget,
      assertCurrent,
      iconPath: iconFile ? this.iconPath(iconFile) : null,
      // 只有 Studio 里的名称变了才改文件名，用户在 Finder 里自己改的名保持不动。
      candidates: name === record.appliedName ? [] : candidatePaths(dirname(path), name),
    })
    await this.writeRecord({ ...location, appliedName: name, appliedIconFile: iconFile })
    return true
  }

  private desiredAliasName(): string {
    return aliasFileName(this.options.settings.getAll().workbenchName, this.options.defaultName)
  }

  private get loadedIconFile(): string {
    return this.icon?.file ?? ''
  }

  private iconPath(file: string): string {
    return join(this.options.directory, file)
  }

  private get recordPath(): string {
    return join(this.options.directory, 'desktop-alias.json')
  }

  private async readRecord(): Promise<AliasRecord | null> {
    try {
      const value = JSON.parse(await readFile(this.recordPath, 'utf8')) as Partial<AliasRecord>
      if (
        typeof value?.id !== 'string' ||
        !value.id ||
        typeof value.path !== 'string' ||
        !value.path
      )
        throw new Error('替身记录缺少归属或路径')
      return {
        id: value.id,
        path: value.path,
        reference: typeof value.reference === 'string' ? value.reference : null,
        placementPending: value.placementPending === true,
        appliedName: String(value.appliedName ?? ''),
        appliedIconFile: String(value.appliedIconFile ?? ''),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new AliasRecordError(RECORD_UNAVAILABLE, { cause: error })
    }
  }

  private writeRecord(record: AliasRecord): Promise<void> {
    return this.writeAtomically(this.recordPath, JSON.stringify(record, null, 2))
  }

  private async writeAtomically(path: string, content: Buffer | string): Promise<void> {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 })
    const temporary = `${path}.tmp-${randomUUID()}`
    try {
      await writeFile(temporary, content, { mode: 0o600, flag: 'wx', flush: true })
      await rename(temporary, path)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  private async removeUnusedIcons(): Promise<void> {
    const files = await readdir(this.options.directory).catch(() => [])
    for (const file of files)
      if (WORKBENCH_ICON_FILE_PATTERN.test(file) && file !== this.loadedIconFile)
        await rm(this.iconPath(file), { force: true }).catch(() => undefined)
  }

  private enqueueSettings<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.settingsQueue.then(operation, operation)
    this.settingsQueue = result.catch(() => undefined)
    return result
  }

  private enqueueAlias<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.aliasQueue.then(operation, operation)
    this.aliasQueue = result.catch(() => undefined)
    return result
  }
}

function candidatePaths(directory: string, name: string): string[] {
  return Array.from({ length: MAX_NAME_ATTEMPTS }, (_, index) =>
    join(directory, aliasFileNameCandidate(name, index + 1)),
  )
}

function aliasError(error: unknown): string {
  if (error instanceof AliasRecordError) return RECORD_UNAVAILABLE
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'EPERM' || code === 'EACCES')
    return '没有桌面文件夹的访问权限。请在「系统设置 → 隐私与安全性 → 文件与文件夹」中允许 Studio 访问桌面，再重试'
  return '系统没有完成替身操作，请重试'
}
