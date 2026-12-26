import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { z } from 'zod'
import type {
  AndroidUpsertKnownDeviceInput,
  KnownAndroidDevice,
} from '../../shared/ipc/android'
import {
  androidDeviceNameSchema,
  androidDeviceNoteSchema,
  androidHostPortSchema,
} from '../../shared/ipc/android-contract'

const MAX_KNOWN_DEVICES = 100
const TOUCH_THROTTLE_MS = 5 * 60 * 1000

const knownDeviceSchema = z
  .object({
    id: z.uuid(),
    name: androidDeviceNameSchema,
    address: androidHostPortSchema,
    note: androidDeviceNoteSchema,
    model: z.string().trim().max(120).optional(),
    androidVersion: z.string().trim().max(64).optional(),
    lastSeenAt: z.string().min(1).max(64).optional(),
    createdAt: z.string().min(1).max(64),
    updatedAt: z.string().min(1).max(64),
  })
  .strict()

const fileSchema = z
  .object({
    version: z.literal(1),
    devices: z.array(knownDeviceSchema).max(MAX_KNOWN_DEVICES),
  })
  .strict()

type KnownDeviceFile = z.infer<typeof fileSchema>

export interface KnownAndroidListResult {
  devices: KnownAndroidDevice[]
  notice?: string
}

/**
 * 已知 Wi-Fi Android 设备的薄记录所有者（仅存备注名、用途备注与上次连接地址，不含配对码或任何密钥）。
 *
 * 持久化在 userData/android/known-devices.json：写入串行 + 临时文件原子替换 + zod 校验。
 * 文件损坏时备份并从空列表恢复，同时返回提示而不阻断启动或主机页。
 */
export class KnownAndroidStore {
  private state: KnownDeviceFile | null = null
  private notice: string | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(): Promise<KnownAndroidListResult> {
    return this.run(async () => {
      const state = await this.load()
      return {
        devices: state.devices.map((item) => ({ ...item })),
        ...(this.notice ? { notice: this.notice } : {}),
      }
    })
  }

  /** 新增或更新已知 Wi-Fi 手机：按 id 匹配，未提供 id 时按 address 去重更新。 */
  upsert(
    input: AndroidUpsertKnownDeviceInput,
  ): Promise<{ device: KnownAndroidDevice; devices: KnownAndroidDevice[] }> {
    return this.run(async () => {
      const state = await this.load()
      const nowIso = this.now().toISOString()
      const normalizedAddress = input.address.trim()
      const existing =
        (input.id ? state.devices.find((item) => item.id === input.id) : undefined) ??
        state.devices.find((item) => item.address === normalizedAddress)

      const next = knownDeviceSchema.parse({
        id: existing?.id ?? randomUUID(),
        name: input.name.trim(),
        address: normalizedAddress,
        note: (input.note ?? existing?.note ?? '').trim(),
        ...(input.model?.trim()
          ? { model: input.model.trim() }
          : existing?.model
            ? { model: existing.model }
            : {}),
        ...(input.androidVersion?.trim()
          ? { androidVersion: input.androidVersion.trim() }
          : existing?.androidVersion
            ? { androidVersion: existing.androidVersion }
            : {}),
        ...(existing?.lastSeenAt ? { lastSeenAt: existing.lastSeenAt } : {}),
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      })

      const rest = state.devices.filter(
        (item) => item.id !== next.id && item.address !== next.address,
      )
      if (!existing && rest.length >= MAX_KNOWN_DEVICES) {
        throw new Error(`已记忆 Android 设备数量已达上限（${MAX_KNOWN_DEVICES} 台）`)
      }
      const nextDevices = [next, ...rest]
      await this.save({ version: 1, devices: nextDevices })
      return {
        device: { ...next },
        devices: nextDevices.map((item) => ({ ...item })),
      }
    })
  }

  remove(id: string): Promise<{ devices: KnownAndroidDevice[] }> {
    return this.run(async () => {
      const state = await this.load()
      const nextDevices = state.devices.filter((item) => item.id !== id)
      if (nextDevices.length !== state.devices.length) {
        await this.save({ version: 1, devices: nextDevices })
      }
      return { devices: nextDevices.map((item) => ({ ...item })) }
    })
  }

  /** 在线设备同步元数据时轻量更新（防高频写盘：仅在型号/版本变化或超过 5 分钟时落盘）。 */
  touchByAddress(
    address: string,
    meta: { model?: string; androidVersion?: string },
  ): Promise<void> {
    return this.run(async () => {
      const state = await this.load()
      const index = state.devices.findIndex((item) => item.address === address)
      if (index === -1) return
      const current = state.devices[index]!
      const nowDate = this.now()
      const nowMs = nowDate.getTime()
      const lastMs = current.lastSeenAt ? Date.parse(current.lastSeenAt) : Number.NaN
      const nextModel = meta.model?.trim() || current.model
      const nextVersion = meta.androidVersion?.trim() || current.androidVersion
      const metaChanged = nextModel !== current.model || nextVersion !== current.androidVersion
      const stale = !Number.isFinite(lastMs) || nowMs - lastMs >= TOUCH_THROTTLE_MS
      if (!metaChanged && !stale) return

      const updated: KnownAndroidDevice = {
        ...current,
        ...(nextModel ? { model: nextModel } : {}),
        ...(nextVersion ? { androidVersion: nextVersion } : {}),
        lastSeenAt: nowDate.toISOString(),
        updatedAt: nowDate.toISOString(),
      }
      const nextDevices = [...state.devices]
      nextDevices[index] = updated
      await this.save({ version: 1, devices: nextDevices })
    })
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async load(): Promise<KnownDeviceFile> {
    if (this.state) return this.state
    try {
      const raw = await readFile(this.filePath, 'utf8')
      this.state = fileSchema.parse(JSON.parse(raw))
      this.notice = undefined
      return this.state
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = { version: 1, devices: [] }
        return this.state
      }
      const backup = `${this.filePath}.corrupt-${this.now().getTime()}`
      await rename(this.filePath, backup).catch(() => undefined)
      this.notice = `已知 Android 设备文件损坏，已备份为 ${basename(backup)} 并从空列表恢复`
      this.state = { version: 1, devices: [] }
      return this.state
    }
  }

  private async save(next: KnownDeviceFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(tmp, this.filePath)
    this.state = next
    this.notice = undefined
  }
}
