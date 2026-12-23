import { randomUUID } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// All worktrees share the same locks. Never break a lock based on age alone.
export function readRecord(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export function saveRecord(path, data, { exclusive = false } = {}) {
  const tmp = path + '.' + randomUUID()
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
    // Publish complete JSON even when another session reads the lock at acquisition.
    if (exclusive) linkSync(tmp, path)
    else renameSync(tmp, path)
  } finally {
    rmSync(tmp, { force: true })
  }
}

export async function withLock(path, record, task, { superseded, interval = 1000, canEnter } = {}) {
  const deadline = Date.now() + 60 * 60_000
  let waiting = false
  while (true) {
    if (superseded?.()) return 'superseded'
    if (Date.now() >= deadline) throw Error('仓库正在使用，请核对持锁进程 ' + path)
    if (canEnter && !canEnter()) {
      if (!waiting)
        console.log('Mac 验证排队', record.kind, record.sha ?? record.tree ?? record.step)
      waiting = true
      await delay(interval)
      continue
    }
    try {
      saveRecord(path, { pid: process.pid, startedAt: new Date(), ...record }, { exclusive: true })
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (record.kind === 'release' && readRecord(path)?.kind === 'release')
        throw Error('已有正式发布正在运行，请跟踪原发布')
      if (!waiting) console.log('等待仓库任务完成 ' + path)
      waiting = true
      await delay(interval)
    }
  }
  try {
    if (superseded?.()) return 'superseded'
    return await task(waiting)
  } finally {
    rmSync(path, { force: true })
  }
}

export const mainLock = (common) => join(common, 'cclink-release.lock')
export const publisherLock = (common) => join(common, 'studio-publisher.lock')
export const macLock = (common) => join(common, 'studio-mac.lock')
export const latestPath = (common) => join(common, 'studio-delivery', 'latest.json')
export const macResultPath = (common, sha) => join(common, 'studio-delivery', 'mac', sha + '.json')

export function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

export function records(directory) {
  try {
    return readdirSync(directory)
      .filter((file) => file.endsWith('.json'))
      .map((file) => readRecord(join(directory, file)))
      .filter(Boolean)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

const priority = ['repair', 'affected', 'verify']
const queueDir = (common) => join(common, 'studio-mac-queue')
export function macQueue(common) {
  const jobs = records(queueDir(common))
    .filter((job) => isAlive(job.pid) && priority.includes(job.kind))
    .sort(
      (a, b) =>
        priority.indexOf(a.kind) - priority.indexOf(b.kind) ||
        Number(BigInt(a.order) - BigInt(b.order)) ||
        a.id.localeCompare(b.id),
    )
  // Only the focused jobs present at the step boundary may overtake this
  // verification. Later arrivals get priority at the next boundary.
  const index = jobs.findIndex((job) => job.kind === 'verify')
  const next = jobs[index]
  if (!next?.yieldThrough) return jobs
  const cutoff = BigInt(next.yieldThrough)
  const focused = jobs.slice(0, index)
  return [
    ...focused.filter((job) => BigInt(job.order) <= cutoff),
    next,
    ...focused.filter((job) => BigInt(job.order) > cutoff),
    ...jobs.slice(index + 1),
  ]
}

// Keep one ticket for the whole suite, but only hold the desktop during a step.
// A focused check may run at the next boundary, never inside an active Electron run.
export async function withMacQueue(common, record, task, { superseded, interval = 500 } = {}) {
  if (!priority.includes(record.kind)) throw Error('未知的 Mac 检查类型')
  const id = randomUUID()
  const path = join(queueDir(common), id + '.json')
  mkdirSync(queueDir(common), { recursive: true, mode: 0o700 })
  const ticket = {
    ...record,
    id,
    pid: process.pid,
    enqueuedAt: new Date().toISOString(),
    order: process.hrtime.bigint().toString(),
  }
  saveRecord(path, ticket)
  try {
    let admitted = false
    const run = (step, execute, { desktop = true } = {}) => {
      // The admitted suite keeps the first verification ticket throughout.
      // Only focused Electron checks can use the desktop during a headless step.
      if (!desktop) {
        if (ticket.kind !== 'verify' || !admitted || !['install', 'verify'].includes(step))
          throw Error('未经调度或需要桌面的检查不能并行')
        if (superseded?.()) return 'superseded'
        delete ticket.yieldThrough
        ticket.headless = step
        saveRecord(path, ticket)
        return execute()
      }
      if (ticket.kind === 'verify') {
        delete ticket.headless
        ticket.yieldThrough = process.hrtime.bigint().toString()
        saveRecord(path, ticket)
      }
      return withLock(
        macLock(common),
        { ...ticket, step },
        (waiting) => {
          if (step === 'prepare') admitted = true
          return execute(waiting)
        },
        {
          interval,
          superseded,
          canEnter: () => macQueue(common)[0]?.id === id,
        },
      )
    }
    return await task(run)
  } finally {
    rmSync(path, { force: true })
  }
}
