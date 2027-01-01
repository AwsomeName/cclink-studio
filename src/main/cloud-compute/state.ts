import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** One ordered mutation stream per provider. A failed operation must not poison later ones. */
export class ComputeQueue {
  private tail = Promise.resolve()
  run<T>(operation: () => Promise<T>) {
    const result = this.tail.then(operation)
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }
  drain() {
    return this.tail
  }
}

export async function saveComputeState(file: string, json: string) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomBytes(8).toString('hex')
  try {
    await writeFile(tmp, json, { mode: 0o600, flag: 'wx' })
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true })
  }
}
