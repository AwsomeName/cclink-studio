import { lstatSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { saveRecord } from '../release/coordination.mjs'
import {
  assertRoot,
  cloudFacts,
  displayText,
  localFacts,
  publicRelease,
  releaseContents,
} from './facts.mjs'
import { createHost, withSignal } from './host.mjs'
import { activeRun, beginRun, claim, closed, guarded } from './runs.mjs'
import { blockers, evidence, project, targetVersion } from './state.mjs'

const empty = Array(6).fill(false)
const statusDir = (root) => join(root, '.cache/release-console')
export function writeStatus(root, data) {
  const out = join(root, 'outputs')
  mkdirSync(out, { recursive: true })
  if (!lstatSync(out).isDirectory()) throw Error('状态目录无效')
  saveRecord(join(out, 'release-status.json'), data)
  return data
}

// Anchor the displayed release at the last local tree actually present on the
// candidate chain. Include later clone-only repairs, never the version commit.
export async function runContents(root, run, git, cloud) {
  const chain = (cloud.chain || []).filter((row) => !row.version)
  let head = cloud.tagSha ? run.local : git.head
  let extra = []
  for (let i = chain.length - 1; i >= 0; i--) {
    const row = chain[i]
    const local = git.firstParents?.find(([, tree]) => tree === row.tree)
    if (!local) continue
    head = local[0]
    extra = chain
      .slice(i + 1)
      .reverse()
      .map(({ sha, title, time }) => ({ sha: sha.slice(0, 9), title, time }))
    break
  }
  const contents =
    head === run.local ? run.contents : await releaseContents(root, run.baseline, head)
  return [...extra, ...contents]
}

function publicLink(value) {
  if (
    /^https:\/\/github\.com\/AwsomeName\/cclink-studio\/releases\/(?:tag|download)\/v[\d.]+(?:\/[\w.-]+)?$/.test(
      value,
    )
  )
    return value
}

// Only allow display facts through. Never serialize the host, run, errors or command feed.
export function statusView(git, cloud, host, run, contents = cloud.contents) {
  const concurrent = run && !closed(run) && !run.studio
  const active = run?.studio && !closed(run) ? run : null
  const view = project(active, git, cloud, {})
  const { phase, steps, repairs, current, label, workflow, retry } = view
  const done = phase === 'done'
  const blocked = active ? [] : blockers(git, cloud, { ...host, concurrent }, git.next)
  return {
    updated: Date.now(),
    version: git.version,
    branch: displayText(git.branch),
    next: git.next,
    target: active?.version,
    waiting: {
      changes: '有未登记的改动，需确定发布范围',
      diverged: '远端与本地历史分叉，需确定处理方式',
      branch: '有分支归属待核对',
    }[active?.waiting],
    phase,
    steps,
    repairs,
    label: blocked.length ? '不能发版' : label,
    workflow,
    retry,
    current: current?.slice(0, 9),
    blocked,
    commits: (contents ?? []).map(({ sha, title, time }) => ({
      sha,
      title: displayText(title),
      time,
    })),
    ...(done && {
      release: { url: publicLink(cloud.release.url), dmg: publicLink(cloud.release.dmg) },
    }),
  }
}

export async function inspect(root) {
  const [git, latest] = await Promise.all([localFacts(root, null, true), publicRelease(root)])
  const commits = await releaseContents(root, latest.tag, git.head)
  const view = statusView(git, { tags: new Set(), contents: commits }, {}, null)
  return { ...view, baseline: latest.tag, scope: '只读预览，未查询工作流和会话' }
}

function assertOwner(run, id) {
  if (!id || !run?.studio || run.runId !== id || closed(run)) throw Error('发版运行已变化')
}

export function statusController(
  root,
  {
    local = localFacts,
    remote = cloudFacts,
    dir = statusDir(root),
    host = createHost(root, dir),
    write = (data) => writeStatus(root, data),
  } = {},
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const record = join(dir, 'active.json')
  const owner = () => activeRun(dir)
  async function refresh(action = 'refresh', arg, reason) {
    const before = owner()
    const starting = action === 'start'
    const run = before?.studio && !closed(before) ? before : null
    if (!starting && action !== 'refresh') assertOwner(run, arg)
    if (starting && before && !closed(before)) throw Error('已有未完结运行')
    const [localResult, cloudResult, hostResult] = await Promise.allSettled([
      local(root, run, !run && !starting),
      remote(root, run, run || starting ? 'main' : 'HEAD'),
      run ? null : host.otherRelease(starting),
    ])
    if (localResult.status === 'rejected') throw localResult.reason
    const git = localResult.value
    if (cloudResult.status === 'rejected' || hostResult.status === 'rejected') {
      const reason =
        cloudResult.status === 'rejected'
          ? '无法核对公开版本、远端记录或提交基线'
          : '无法核对其他发版会话'
      if (!run)
        guarded(dir, () => {
          if (owner()?.runId === before?.runId) {
            const view = statusView(git, cloudResult.value || { tags: new Set() }, {}, before)
            write({ ...view, label: '不能发版', blocked: [...view.blocked, reason] })
          }
        })
      throw Error(reason, { cause: cloudResult.reason || hostResult.reason })
    }
    const cloud = cloudResult.value,
      other = hostResult.value
    if (starting) {
      const version = targetVersion(arg, git.version)
      const reasons = blockers(git, cloud, { other }, version)
      if (reasons.length) {
        guarded(dir, () => {
          if (owner()?.runId === before?.runId)
            write({
              ...statusView(git, cloud, { other }, before),
              blocked: reasons,
              label: '不能发版',
            })
        })
        throw Error(reasons.join('，'))
      }
      const next = beginRun(
        dir,
        git,
        cloud,
        version,
        {
          studio: true,
          contents: cloud.contents,
          baseline: cloud.latestSha,
        },
        (run) => write(statusView(git, cloud, {}, run, run.contents)),
      )
      return { runId: next.runId, version }
    }
    const contents = run ? await runContents(root, run, git, cloud) : cloud.contents
    return guarded(dir, () => {
      const latest = owner()
      if (latest?.runId !== before?.runId || closed(latest) !== closed(before))
        throw Error('运行已变化，请重新刷新')
      if (!run) return write(statusView(git, cloud, { other }, latest))
      if (latest.sampledAt > cloud.at) {
        if (action === 'watch') return { phase: 'superseded' }
        throw Error('已有更新的采样，请重试')
      }
      const next = { ...latest, sampledAt: cloud.at, ...evidence(latest, git, cloud) }
      if (action === 'wait')
        next.waiting = ['changes', 'diverged', 'branch'].includes(reason) ? reason : true
      if (action === 'resume' || action === 'end') next.waiting = false
      const data = statusView(git, cloud, {}, next, contents)
      if (data.phase === 'done') next.finished = { at: data.updated, versionSha: cloud.tagSha }
      else if (action === 'end') {
        if (cloud.active || git.locks.some((l) => l.active)) throw Error('发版仍有占用，请先核对')
        next.stopped = { at: data.updated, tagged: !!cloud.tagSha }
        Object.assign(data, { phase: 'stopped', label: '已停止', steps: empty })
      }
      saveRecord(record, next)
      return write(data)
    })
  }
  // Foreground only. Each batch is bounded even if the caller disappears without a signal.
  async function watch(id, { duration = 50000, interval = 20000, parent = process.ppid } = {}) {
    assertOwner(owner(), id)
    const release = claim(dir, 'watch')
    const stop = new AbortController()
    const abort = () => stop.abort()
    const deadline = setTimeout(abort, duration)
    const monitor = setInterval(() => {
      try {
        const current = owner()
        if (process.ppid !== parent || current?.runId !== id || closed(current)) abort()
      } catch {
        abort()
      }
    }, 500)
    let failed
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
    for (const name of signals) process.on(name, abort)
    try {
      while (!stop.signal.aborted) {
        try {
          const view = await withSignal(stop.signal, () => refresh('watch', id))
          failed = null
          if (view.phase === 'done') return view.phase
        } catch (error) {
          // A network blip must not end the batch. An aborted sample is not a failure.
          if (!stop.signal.aborted) failed = error
        }
        await sleep(interval, undefined, { signal: stop.signal })
      }
    } catch (error) {
      if (!stop.signal.aborted) throw error
    } finally {
      clearTimeout(deadline)
      clearInterval(monitor)
      for (const name of signals) process.off(name, abort)
      release()
    }
    if (failed) throw failed
    return '本轮监控已结束'
  }
  return { refresh, watch }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action = 'refresh', arg, reason] = process.argv.slice(2)
  const root = process.cwd()
  if (action === '--read-only') console.log(JSON.stringify(await inspect(root), null, 2))
  else {
    if (!['refresh', 'start', 'watch', 'wait', 'resume', 'end'].includes(action))
      throw Error('操作无效')
    await assertRoot(root, action === 'refresh')
    const status = statusController(root)
    const result =
      action === 'watch' ? await status.watch(arg) : await status.refresh(action, arg, reason)
    console.log(action === 'watch' || action === 'start' ? result : result.phase)
  }
}
