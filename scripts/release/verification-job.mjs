import { fork } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { delivery, mainCiRuns } from './delivery.mjs'
import { readRecord, saveRecord } from './coordination.mjs'
import { verifyMac } from './verify-mac.mjs'

// Start one observer per actual push. The existing shared Mac queue owns all
// execution, cancellation and exact-SHA reuse, including concurrent releases.
export async function schedule(sha, path) {
  const child = fork(fileURLToPath(import.meta.url), [sha], {
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    execArgv: [],
  })
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill()
      reject(Error('后台验证启动超时，请检查 --status 后 --resume'))
    }, 30_000)
    const failed = () => {
      clearTimeout(timeout)
      reject(Error('后台验证启动失败，请检查 --status 后 --resume'))
    }
    child.once('error', failed)
    child.once('exit', failed)
    child.once('message', (accepted) => {
      clearTimeout(timeout)
      child.off('exit', failed)
      child.unref()
      const record = readRecord(path)
      if (accepted !== sha || record?.pid !== child.pid || record.sha !== sha) return failed()
      resolve()
    })
  })
}

export async function observeCi(sha, repo, { runs = mainCiRuns, sleep = delay } = {}) {
  for (let attempt = 0; attempt < 100; attempt++) {
    let run
    try {
      run = runs(sha).find((entry) => entry.headSha === sha)
    } catch {
      // Transient API failure is not a CI result.
    }
    if (run) {
      repo.noteCi(run)
      if (run.status === 'completed') return run.conclusion === 'success' ? 'success' : 'failure'
    }
    await sleep(attempt < 6 ? 3000 : 30000)
  }
  return 'unknown'
}

export async function monitor(
  sha,
  path,
  repo,
  { mac = verifyMac, ci = observeCi, ready = () => {} } = {},
) {
  const job = { sha, pid: process.pid, state: 'running', startedAt: new Date() }
  const save = () => saveRecord(path, { ...job, updatedAt: new Date() })
  save()
  ready()
  async function track(key, check) {
    try {
      job[key] = await check()
    } catch (error) {
      job[key] = 'failure'
      // Only persist known diagnostics. CLI errors can contain request data.
      const reason = [
        '源码 SHA 已变化',
        '验证脚本存在未提交改动',
        '完整检查需要 Apple Silicon Mac 和 Node 22',
        '仅仓库所有者可以登记 Mac 验证',
        '隔离源码被修改',
      ].find((item) => item === error.message)
      job[key + 'Error'] =
        reason ??
        (key === 'mac'
          ? '核对 Mac 预检、GitHub 状态及 studio-mac-logs/' + sha
          : '核对 Ubuntu CI 和本地记录')
    }
    save()
  }
  await Promise.all([
    track('mac', async () => {
      if ((await mac(sha, true, { queued: true })) === 'superseded') {
        repo.noteSuperseded(sha)
        return 'superseded'
      }
      return 'success'
    }),
    track('ci', () => ci(sha, repo)),
  ])
  job.state =
    ['failure', 'unknown', 'superseded'].find((state) => [job.mac, job.ci].includes(state)) ??
    'success'
  save()
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.send) {
  const sha = process.argv[2]
  const repo = delivery()
  const { head, latest, originMain } = repo.status()
  if (
    !/^[0-9a-f]{40}$/.test(sha) ||
    sha !== head ||
    sha !== latest?.sha ||
    sha !== originMain ||
    readRecord(join(repo.common, 'studio-delivery', sha + '.json'))?.sha !== sha
  )
    throw Error('后台验证只接受已登记并推送的当前 main')
  const path = join(repo.common, 'studio-delivery', 'jobs', sha + '.json')
  await monitor(sha, path, repo, {
    ready() {
      process.send(sha)
      process.disconnect()
    },
  })
}
