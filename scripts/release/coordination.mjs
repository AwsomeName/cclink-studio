import { readFileSync, rmSync, writeFileSync } from 'node:fs'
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

export async function withLock(path, record, task, { superseded, interval = 1000 } = {}) {
  const deadline = Date.now() + 60 * 60_000
  let waiting = false
  while (true) {
    if (superseded?.()) return 'superseded'
    try {
      writeFileSync(
        path,
        JSON.stringify({ pid: process.pid, startedAt: new Date(), ...record }) + '\n',
        {
          flag: 'wx',
          mode: 0o600,
        },
      )
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (record.kind === 'release' && readRecord(path)?.kind === 'release')
        throw Error('已有正式发布正在运行，请跟踪原发布')
      if (Date.now() >= deadline) throw Error('仓库正在使用，请核对持锁进程 ' + path)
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
export const macLock = (common) => join(common, 'studio-mac.lock')
export const latestPath = (common) => join(common, 'studio-delivery', 'latest.json')
