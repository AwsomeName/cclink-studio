import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { CapabilityError, selectionSchema } from '../../shared/custom-capability/capability-bridge'
import { capabilityId } from '../../shared/custom-capability/capability-schema'
import { missing } from './capability-definition'

import { projectRef } from '../fs/local-project-files'
export { projectRef, projectKey } from '../fs/local-project-files'
export type ProjectRef = ReturnType<typeof projectRef>
export const hashSchema = z.string().regex(/^[0-9a-f]{64}$/)
export const healthSchema = z.enum(['unknown', 'ready', 'error'])
const record = z.strictObject({
  trust: z.strictObject({ hash: hashSchema, digests: z.record(z.string(), hashSchema) }).optional(),
  sessions: z
    .strictObject({ design: z.string().optional(), work: z.string().optional() })
    .optional(),
  selection: selectionSchema.optional(),
  health: z.strictObject({ hash: hashSchema, status: healthSchema }).optional(),
})
export type CapabilityRecord = z.infer<typeof record>
const registry = z.strictObject({
  version: z.literal(1),
  entries: z.record(z.string().regex(/^[0-9a-f]{64}:[a-z0-9-]{1,48}$/), record),
})

export async function atomicJson(path: string, value: unknown, check?: () => void) {
  const temp = path + '.' + randomUUID() + '.tmp'
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  try {
    await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    check?.()
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}
export class CapabilityLocalStore {
  readonly directory: string
  private readonly path: string
  private writing = Promise.resolve()
  constructor(userData: string) {
    this.directory = join(userData, 'custom-capabilities')
    this.path = join(this.directory, 'registry.json')
  }
  private async load(): Promise<z.infer<typeof registry>> {
    const raw = await readFile(this.path, 'utf8').catch((e) => {
      if (!missing(e)) throw e
    })
    if (raw !== undefined) {
      try {
        return registry.parse(JSON.parse(raw))
      } catch {
        await rename(this.path, this.path + '.corrupt-' + randomUUID())
      }
    }
    return { version: 1, entries: {} }
  }
  private serial<T>(operation: (data: z.infer<typeof registry>) => Promise<T>) {
    return this.enqueue(async () => operation(await this.load()))
  }
  // Older clients quarantine registries with unknown keys. Keep preferences separate.
  home(
    project: Pick<ProjectRef, 'key' | 'assertCurrent'>,
    selection?: string | null,
    removeOnly?: string,
  ) {
    const path = join(this.directory, 'homes', hashSchema.parse(project.key) + '.json')
    return this.enqueue(async () => {
      project.assertCurrent()
      if (selection === undefined || removeOnly) {
        const raw = await readFile(path, 'utf8').catch((e) => {
          if (!missing(e)) throw e
        })
        project.assertCurrent()
        const current = raw === undefined ? null : capabilityId.nullable().parse(JSON.parse(raw))
        if (selection === undefined || current !== removeOnly) return current
      }
      const next = capabilityId.nullable().parse(selection)
      await atomicJson(path, next, () => project.assertCurrent())
      return next
    })
  }
  private enqueue<T>(operation: () => Promise<T>) {
    const task = this.writing.then(operation)
    this.writing = task.then(
      () => {},
      () => {},
    )
    return task
  }
  owner(conversationId: string) {
    return this.serial(async ({ entries }) => {
      for (const [index, entry] of Object.entries(entries)) {
        for (const mode of ['design', 'work'] as const)
          if (entry.sessions?.[mode] === conversationId)
            return { key: index.slice(0, 64), id: index.slice(65), mode }
      }
      return null
    })
  }
  session(
    project: Pick<ProjectRef, 'key' | 'assertCurrent'>,
    id: string,
    mode: 'work' | 'design',
    change?: { previous?: string; next?: string },
  ) {
    const index = project.key + ':' + capabilityId.parse(id)
    return this.serial(async (data) => {
      project.assertCurrent()
      const entry = data.entries[index] ?? {}
      const current = entry.sessions?.[mode]
      if (!change || change.next === current) return current
      if (
        current !== change.previous ||
        (change.next &&
          Object.values(data.entries).some((e) =>
            Object.values(e.sessions ?? {}).includes(change.next!),
          ))
      )
        throw new CapabilityError('conflict', '会话已被绑定')
      entry.sessions = { ...entry.sessions, [mode]: change.next }
      data.entries[index] = record.parse(entry)
      await atomicJson(this.path, data)
      return change.next
    })
  }
  transaction(key: string, id: string, update?: (entry: CapabilityRecord) => void) {
    const index = hashSchema.parse(key) + ':' + capabilityId.parse(id)
    return this.serial(async (data) => {
      const entry = data.entries[index] ?? {}
      if (update) {
        update(entry)
        data.entries[index] = record.parse(entry)
        await atomicJson(this.path, data)
      }
      return entry
    })
  }
  journal(key: string) {
    return join(this.directory, 'pending', hashSchema.parse(key) + '.json')
  }
  flush() {
    return this.writing
  }
}
