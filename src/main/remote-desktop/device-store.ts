import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { desktopHostKey, type SaveRemoteDesktopDeviceInput } from '../../shared/ipc/remote-desktop'

const MAX_DEVICES = 64
const MAX_BINDINGS = 256

const deviceSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(80),
    host: z.string().min(1).max(253),
    port: z.number().int().min(5900).max(5999),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .strict()
const fileSchema = z.object({
  version: z.literal(1),
  devices: z.array(deviceSchema).max(MAX_DEVICES),
  hostBindings: z.record(desktopHostKey, z.uuid()).catch({}).transform(trimBindings),
})

function trimBindings(bindings: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(bindings).slice(-MAX_BINDINGS))
}

type Catalog = z.infer<typeof fileSchema>

export type StoredDesktopDevice = z.infer<typeof deviceSchema>

/**
 * Single owner of `userData/remote-desktop/devices.json`: name, host and port of machines this
 * Studio connects to. Credentials are never written here (see CredentialService).
 */
export class RemoteDesktopDeviceStore {
  private catalog: Catalog | null = null
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly directory: string,
    private readonly now: () => number = Date.now,
  ) {}

  private get file(): string {
    return join(this.directory, 'devices.json')
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const job = this.tail.then(fn, fn)
    this.tail = job.catch(() => {})
    return job
  }

  private async load(): Promise<Catalog> {
    if (this.catalog) return this.catalog
    try {
      this.catalog = fileSchema.parse(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Keep the unreadable file untouched for diagnosis; start with an empty catalog in memory.
        console.warn('[RemoteDesktop] 设备列表无法读取，本次按空列表处理:', String(error))
      }
      this.catalog = { version: 1, devices: [], hostBindings: {} }
    }
    return this.catalog
  }

  private async persist(catalog: Catalog): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temp = `${this.file}.${randomUUID()}.tmp`
    await writeFile(temp, JSON.stringify(catalog, null, 2), { mode: 0o600 })
    await rename(temp, this.file)
    this.catalog = catalog
  }

  list(): Promise<StoredDesktopDevice[]> {
    return this.serial(async () => [...(await this.load()).devices])
  }

  get(id: string): Promise<StoredDesktopDevice | undefined> {
    return this.serial(async () => (await this.load()).devices.find((device) => device.id === id))
  }

  boundDevice(keys: string | readonly string[]): Promise<StoredDesktopDevice | null> {
    return this.serial(async () => {
      const { devices, hostBindings } = await this.load()
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        const match = devices.find((device) => device.id === hostBindings[key])
        if (match) return match
      }
      return null
    })
  }

  bindHost(keys: string | readonly string[], deviceId: string): Promise<boolean> {
    return this.serial(async () => {
      const catalog = await this.load()
      const group = typeof keys === 'string' ? [keys] : keys
      if (
        !group.length ||
        !group.every((key) => desktopHostKey.safeParse(key).success) ||
        !catalog.devices.some((device) => device.id === deviceId)
      )
        return false
      const bindings = { ...catalog.hostBindings }
      for (const key of group) delete bindings[key]
      bindings[group[0]] = deviceId
      await this.persist({ ...catalog, hostBindings: trimBindings(bindings) })
      return true
    })
  }

  /** Update by id, else reuse a device with the same host and port, else create one. */
  save(input: SaveRemoteDesktopDeviceInput): Promise<StoredDesktopDevice> {
    return this.serial(async () => {
      const catalog = await this.load()
      const { devices } = catalog
      const host = input.host.trim().toLowerCase()
      const existing =
        (input.id && devices.find((device) => device.id === input.id)) ||
        devices.find((device) => device.host === host && device.port === input.port)
      const at = this.now()
      const next: StoredDesktopDevice = existing
        ? { ...existing, name: input.name.trim(), host, port: input.port, updatedAt: at }
        : {
            id: randomUUID(),
            name: input.name.trim(),
            host,
            port: input.port,
            createdAt: at,
            updatedAt: at,
          }
      const others = devices.filter((device) => device.id !== next.id)
      if (!existing && others.length >= MAX_DEVICES) throw new Error('远程设备数量已达上限')
      await this.persist({ ...catalog, devices: [...others, next] })
      return next
    })
  }
}
