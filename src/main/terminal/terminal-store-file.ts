import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

async function restrictPermissions(path: string): Promise<void> {
  // Some filesystems do not implement POSIX permissions.
  await chmod(path, 0o600).catch(() => {})
}

/** Serialize only when the writer is free. All callers waiting behind it share the next snapshot. */
export class TerminalStoreFile {
  private writing: Promise<void> = Promise.resolve()
  private queued = false
  private dirty = false

  constructor(
    private readonly path: string,
    private readonly snapshot: () => unknown,
  ) {}

  async read(): Promise<string> {
    await restrictPermissions(this.path)
    return readFile(this.path, 'utf-8')
  }

  save(): Promise<void> {
    this.dirty = true
    return this.flush()
  }

  flush(): Promise<void> {
    if (!this.dirty || this.queued) return this.writing
    const persist = async () => {
      this.queued = false
      this.dirty = false
      try {
        await this.replace(JSON.stringify(this.snapshot(), null, 2))
      } catch (error) {
        this.dirty = true
        throw error
      }
    }
    this.queued = true
    this.writing = this.writing.then(persist, persist)
    return this.writing
  }

  private async replace(serialized: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    // Never reuse an older, potentially world-readable temporary file.
    const temporaryPath = `${this.path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, serialized, { encoding: 'utf-8', mode: 0o600, flag: 'wx' })
      await restrictPermissions(temporaryPath)
      await rename(temporaryPath, this.path)
      await restrictPermissions(this.path)
    } catch (error) {
      await unlink(temporaryPath).catch(() => {})
      throw error
    }
  }
}
