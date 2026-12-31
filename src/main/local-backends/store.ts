import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { backendFile, type LocalBackendConfig } from '../../shared/local-backends'
import { runRecord, type RunRecord } from './process-supervisor'
const runFile = z.strictObject({ version: z.literal(1), items: z.array(runRecord) })
export class BackendStore {
  items: LocalBackendConfig[] = []
  records: RunRecord[] = []
  private queue = Promise.resolve()
  private ready = false
  constructor(readonly dir: string) {}
  async load() {
    this.ready = false
    const read = async (name: string) => {
      try {
        return JSON.parse(await readFile(join(this.dir, name + '.json'), 'utf8'))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, items: [] }
        throw e
      }
    }
    this.items = backendFile.parse(await read('local-backends')).items
    this.records = runFile.parse(await read('local-backend-runs')).items
    this.ready = true
  }
  private update(job: () => Promise<void>) {
    const next = this.queue.then(() => {
      if (!this.ready) throw Error('配置不可写')
      return job()
    })
    this.queue = next.catch(() => {})
    return next
  }
  private async write(name: string, data: unknown) {
    const path = join(this.dir, name + '.json'),
      temp = path + '.' + randomUUID()
    try {
      await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
      await rename(temp, path)
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  save(id: string, expected?: number, item?: LocalBackendConfig) {
    return this.update(async () => {
      if (this.items.find((i) => i.id === id)?.revision !== expected)
        throw Error('配置已变化，请刷新')
      const items = this.items.flatMap((i) => (i.id !== id ? [i] : item ? [item] : []))
      if (item && expected === undefined) items.push(item)
      const file = backendFile.parse({ version: 1, items })
      await this.write('local-backends', file)
      this.items = file.items
    })
  }
  record(id: string, ref?: RunRecord) {
    return this.update(async () => {
      const items = this.records.filter((i) => i.id !== id)
      if (ref)
        items.push(
          runRecord.parse(Object.fromEntries(Object.entries(ref).filter(([k]) => k !== 'exit'))),
        )
      await this.write('local-backend-runs', { version: 1, items })
      this.records = items
    })
  }
}
