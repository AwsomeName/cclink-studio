import { randomUUID } from 'node:crypto'
import { renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isAlive, readRecord, saveRecord } from '../release/coordination.mjs'

export const closed = (r) => !!(r?.finished || r?.stopped || r?.testComplete)
export const activeRun = (dir) => readRecord(join(dir, 'active.json'))

// Both entry points use the console's crash-safe guard. Never hold it across an await.
export function guarded(dir, task) {
  const guard = new DatabaseSync(join(dir, 'instance.sqlite'))
  try {
    guard.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE')
    return task()
  } finally {
    guard.close()
  }
}

export function claim(dir, name = 'instance') {
  const file = join(dir, name + '.json')
  return guarded(dir, () => {
    const owner = readRecord(file)
    if (owner && (!Number.isSafeInteger(owner.pid) || owner.pid <= 0))
      throw Error('实例记录损坏，不能接管')
    if (owner && isAlive(owner.pid)) throw Error('发版控制台实例已运行，PID ' + owner.pid)
    saveRecord(file, { pid: process.pid, startedAt: new Date() }, { exclusive: !owner })
    return () => rmSync(file, { force: true })
  })
}

export function beginRun(dir, git, cloud, version, fields, onStart) {
  const run = {
    runId: randomUUID(),
    version,
    started: Date.now(),
    local: git.head,
    tree: git.tree,
    remote: cloud.remote,
    failed: [],
    synced: false,
    ...fields,
  }
  return guarded(dir, () => {
    const file = join(dir, 'active.json')
    const owner = activeRun(dir)
    if (owner) {
      if (!closed(owner) || !/^[\w-]+$/.test(owner.runId))
        throw Object.assign(Error('已有未完结运行'), {
          status: 409,
          threadId: owner.threadId,
          runId: owner.runId,
        })
      renameSync(file, join(dir, owner.runId + '.json'))
    }
    saveRecord(file, run, { exclusive: true })
    try {
      onStart?.(run)
      return run
    } catch (error) {
      // No task has been dispatched yet. Do not strand an unreported reservation.
      rmSync(file)
      throw error
    }
  })
}
