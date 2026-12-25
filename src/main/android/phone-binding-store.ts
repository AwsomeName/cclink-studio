import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { z } from 'zod'
import {
  phoneAppByPackage,
  PHONE_APP_PACKAGES,
  PHONE_APP_PLATFORMS,
} from '../../shared/ipc/android-phone-apps'
import type { PhoneAppBinding, PhoneBindingsResult } from '../../shared/ipc/android'

const MAX_BINDINGS_PER_WORKSPACE = 200

const bindingSchema = z
  .object({
    serial: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((value) => !/[\0\r\n]/u.test(value)),
    packageName: z.enum(PHONE_APP_PACKAGES),
    platform: z.enum(PHONE_APP_PLATFORMS),
    accountId: z.string().trim().min(1).max(128),
    deviceLabel: z.string().max(256).optional(),
    boundAt: z.string().min(1).max(64),
  })
  .strict()
  .refine((value) => phoneAppByPackage(value.packageName)?.platform === value.platform, {
    message: 'App 与平台不一致',
  })

const fileSchema = z
  .object({
    version: z.literal(1),
    workspaces: z.record(
      z.string().min(1).max(256),
      z.array(bindingSchema).max(MAX_BINDINGS_PER_WORKSPACE),
    ),
  })
  .strict()

type BindingFile = z.infer<typeof fileSchema>
export type PhoneBindingDraft = Omit<PhoneAppBinding, 'boundAt'>

const sameSlot = (a: PhoneBindingDraft, serial: string, packageName: string) =>
  a.serial === serial && a.packageName === packageName

/**
 * 真机 App ↔ 全局账号绑定的唯一所有者。
 *
 * 存在 userData 下的本地 JSON，按 workspaceId 隔离；写入串行、先写临时文件再改名，
 * 读取用 zod 校验。文件损坏时另存一份并从空列表开始，同时把情况告诉界面。
 */
export class PhoneBindingStore {
  private state: BindingFile | null = null
  private notice: string | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(workspaceId: string): Promise<PhoneBindingsResult> {
    return this.run(async () => this.result(workspaceId))
  }

  /** 同一台手机的同一个 App 只对应一个账号，重复绑定即替换。 */
  upsert(workspaceId: string, draft: PhoneBindingDraft): Promise<PhoneBindingsResult> {
    return this.run(async () => {
      const state = await this.load()
      const current = state.workspaces[workspaceId] ?? []
      const rest = current.filter((item) => !sameSlot(item, draft.serial, draft.packageName))
      if (rest.length >= MAX_BINDINGS_PER_WORKSPACE) throw new Error('手机绑定数量已达上限')
      const next = bindingSchema.parse({ ...draft, boundAt: this.now().toISOString() })
      await this.save({
        ...state,
        workspaces: { ...state.workspaces, [workspaceId]: [...rest, next] },
      })
      return this.result(workspaceId)
    })
  }

  remove(workspaceId: string, serial: string, packageName: string): Promise<PhoneBindingsResult> {
    return this.run(async () => {
      const state = await this.load()
      const current = state.workspaces[workspaceId] ?? []
      const rest = current.filter((item) => !sameSlot(item, serial, packageName))
      if (rest.length !== current.length)
        await this.save({ ...state, workspaces: { ...state.workspaces, [workspaceId]: rest } })
      return this.result(workspaceId)
    })
  }

  /** 迁移旧绑定：已有同一手机同一 App 的绑定时保留现有绑定，不覆盖。 */
  importMigratedBindings(
    workspaceId: string,
    drafts: PhoneBindingDraft[],
  ): Promise<PhoneBindingsResult & { imported: PhoneBindingDraft[] }> {
    return this.run(async () => {
      const state = await this.load()
      const current = [...(state.workspaces[workspaceId] ?? [])]
      const imported: PhoneBindingDraft[] = []
      let changed = false
      for (const draft of drafts) {
        if (current.some((item) => sameSlot(item, draft.serial, draft.packageName))) {
          if (
            current.some(
              (item) =>
                sameSlot(item, draft.serial, draft.packageName) &&
                item.accountId === draft.accountId,
            )
          )
            imported.push(draft)
          continue
        }
        if (current.length >= MAX_BINDINGS_PER_WORKSPACE) break
        current.push(bindingSchema.parse({ ...draft, boundAt: this.now().toISOString() }))
        imported.push(draft)
        changed = true
      }
      if (changed)
        await this.save({ ...state, workspaces: { ...state.workspaces, [workspaceId]: current } })
      return { ...(await this.result(workspaceId)), imported }
    })
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async result(workspaceId: string): Promise<PhoneBindingsResult> {
    const state = await this.load()
    return {
      bindings: [...(state.workspaces[workspaceId] ?? [])],
      ...(this.notice && { notice: this.notice }),
    }
  }

  private async load(): Promise<BindingFile> {
    if (this.state) return this.state
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.state = { version: 1, workspaces: {} }
      return this.state
    }
    try {
      this.state = fileSchema.parse(JSON.parse(raw))
    } catch {
      const backup = `${this.filePath}.invalid-${this.now().getTime()}`
      await rename(this.filePath, backup)
      this.notice = `手机绑定文件无法读取，已另存为 ${basename(backup)}，请重新绑定`
      this.state = { version: 1, workspaces: {} }
    }
    return this.state
  }

  private async save(next: BindingFile): Promise<void> {
    const parsed = fileSchema.parse(next)
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(parsed, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, this.filePath)
    this.state = parsed
  }
}
