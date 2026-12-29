import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CAPABILITY_LIMITS, capabilityId } from '../../shared/custom-capability/capability-schema'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import {
  fence,
  missing,
  readDefinition,
  readDefinitionBytes,
  writeFiles,
  type DefinitionBytes,
} from './capability-definition'
import {
  atomicJson,
  hashSchema,
  healthSchema,
  type CapabilityLocalStore,
} from './capability-local-store'

import type { CapabilityProject } from './capability-source'

// Older readers skip unknown reasons without deleting their snapshot directories.
const metadata = z.strictObject({
  snapshotId: z.uuid(),
  version: z.number().int().positive(),
  time: z.iso.datetime(),
  reason: z.enum(['design', 'rename', 'sidebar', 'remove', 'restore', 'trust']),
  hash: hashSchema,
  health: healthSchema,
})
type Snapshot = z.infer<typeof metadata>

export class CapabilitySnapshots {
  private readonly directory: string
  constructor(
    private store: CapabilityLocalStore,
    private project: CapabilityProject,
    private id: string,
  ) {
    this.directory = join(
      store.directory,
      'snapshots',
      hashSchema.parse(project.key),
      capabilityId.parse(id),
    )
  }
  async list() {
    const ids = await readdir(this.directory).catch((e) => {
      if (!missing(e)) throw e
      return []
    })
    const items: Snapshot[] = []
    for (const id of ids) {
      if (!z.uuid().safeParse(id).success) continue
      const path = join(this.directory, id, 'meta.json')
      try {
        await fence(path)
        const meta = metadata.parse(JSON.parse(await readFile(path, 'utf8')))
        if (meta.snapshotId === id) items.push(meta)
      } catch {
        /* Never offer a damaged snapshot as a recovery point. */
      }
    }
    return items.sort((a, b) => b.version - a.version)
  }
  async mark(hash: string, health: Snapshot['health']) {
    await this.store.transaction(this.project.key, this.id, (entry) => {
      entry.health = { hash, status: health }
    })
    const item = (await this.list()).find((x) => x.hash === hash)
    if (item)
      await atomicJson(join(this.directory, item.snapshotId, 'meta.json'), { ...item, health })
  }
  async save(bytes: DefinitionBytes, reason: Snapshot['reason']) {
    const items = await this.list()
    if (items[0]?.hash === bytes.hash) return items[0]
    const { health } = await this.store.transaction(this.project.key, this.id)
    const item: Snapshot = {
      snapshotId: randomUUID(),
      version: (items[0]?.version ?? 0) + 1,
      time: new Date().toISOString(),
      reason,
      hash: bytes.hash,
      health: health?.hash === bytes.hash ? health.status : 'unknown',
    }
    const temp = join(this.directory, '.' + item.snapshotId)
    const files = join(temp, 'files')
    await mkdir(files, { recursive: true, mode: 0o700 })
    try {
      await writeFiles(files, bytes.files)
      if ((await readDefinitionBytes(files)).hash !== item.hash)
        throw new CapabilityError('conflict')
      await atomicJson(join(temp, 'meta.json'), item)
      await rename(temp, join(this.directory, item.snapshotId))
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
    items.unshift(item)
    const ready = items.find((x) => x.health === 'ready')
    const discard = items
      .reverse()
      .filter((old) => old !== ready)
      .slice(0, Math.max(0, items.length - CAPABILITY_LIMITS.snapshots))
    for (const old of discard) {
      await rm(join(this.directory, old.snapshotId), { recursive: true, force: true })
    }
    return item
  }
  async ready(snapshotId: string) {
    const item = (await this.list()).find(
      (x) => x.snapshotId === snapshotId && x.health === 'ready',
    )
    if (!item) throw new CapabilityError('denied', '只能预览或恢复已健康运行的快照')
    const version = await readDefinition(join(this.directory, item.snapshotId, 'files'), this.id)
    if (version.hash !== item.hash) throw new CapabilityError('conflict')
    return version
  }
  async restore(current: DefinitionBytes, snapshotId?: string) {
    const item = (await this.list()).find((x) =>
      snapshotId !== undefined
        ? x.snapshotId === snapshotId
        : x.health === 'ready' && x.hash !== current.hash,
    )
    if (!item) throw new CapabilityError('not-found', '没有可自动恢复的版本，请选择快照')
    const version = await readDefinition(join(this.directory, item.snapshotId, 'files'), this.id)
    if (version.hash !== item.hash) throw new CapabilityError('conflict')
    await this.save(current, 'restore')
    return version.files
  }
}
