import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, copyFileSync, existsSync } from 'node:fs'
import { finished } from 'node:stream/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withMacQueue, macResultPath, readRecord, saveRecord, latestPath } from './coordination.mjs'
import { command, groups, macContext, macDescription, macPassed } from './source-checks.mjs'
import { withReleaseWorktree } from './worktree.mjs'

const repo = 'AwsomeName/cclink-studio'
const git = (...args) => command('git', args).trim()

export function macSteps(root) {
  return [
    { name: 'install', args: ['install', '--frozen-lockfile'], minutes: 15 },
    {
      name: 'verify',
      args: ['verify'],
      minutes: 30,
      // Bound concurrent real Git repositories on developer Macs. Keep the original timeouts.
      env: {
        NODE_OPTIONS: '--max-old-space-size=6144',
        VITEST_MAX_FORKS: '3',
        VITEST_MIN_FORKS: '1',
      },
    },
    ...groups.map((group) => {
      const dir = join(root, group)
      return {
        name: group,
        args: ['smoke:' + group],
        minutes: 30,
        env: {
          CCLINK_STUDIO_RUN_DIR: dir,
          CCLINK_STUDIO_LOG_FILE: join(dir, 'cclink-studio-dev.log'),
          CCLINK_STUDIO_SCREEN_NAME: 'studio-' + basename(root) + '-' + group,
          CCLINK_AUTH_SMOKE_PROFILE_ONLY: group === 'auth-window' ? '1' : '',
        },
      }
    }),
  ]
}

export async function runMacSteps(root, execute) {
  const failures = []
  for (const step of macSteps(root)) {
    try {
      await execute(step)
    } catch (error) {
      if (error.name === 'AbortError') throw Object.assign(error, { failures })
      if (step.name === 'install') throw error
      failures.push(step.name)
      console.error(error.message)
    }
  }
  if (failures.length)
    throw Object.assign(new Error('Mac 检查失败 ' + failures.join(', ')), { failures })
}

export async function runStep(source, root, step) {
  const dir = join(root, step.name)
  mkdirSync(dir, { recursive: true })
  const log = createWriteStream(join(dir, 'check.log'), { mode: 0o600 })
  // Do not forward GitHub, signing, profile or smoke overrides into test processes.
  const env = { CI: 'true', TMPDIR: root, ...step.env }
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'SHELL',
    'PNPM_HOME',
    'DEVELOPER_DIR',
  ]) {
    if (process.env[key] && env[key] === undefined) env[key] = process.env[key]
  }
  // Avoid launching the /usr/bin/git xcrun shim for each Git operation.
  if (step.env?.VITEST_MAX_FORKS) {
    const gitBin = dirname(command('/usr/bin/xcrun', ['--find', 'git']).trim())
    env.PATH = gitBin + ':' + env.PATH
  }
  console.log('Mac · pnpm ' + step.args.join(' '))
  const invocation =
    step.args[0] === 'exec' && step.args[1] === 'node'
      ? [process.execPath, ...step.args.slice(2)]
      : ['pnpm', ...step.args]
  const child = spawn('/usr/bin/caffeinate', ['-di', ...invocation], {
    cwd: source,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let aborted = false
  let timedOut = false
  const kill = (signal) => {
    if (!child.pid) return
    try {
      process.kill(-child.pid, signal)
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  const abort = () => {
    aborted = true
    kill('SIGKILL')
  }
  const timer = setTimeout(() => {
    timedOut = true
    kill('SIGKILL')
  }, step.minutes * 60_000)
  process.on('SIGTERM', abort)
  process.on('SIGINT', abort)
  for (const stream of [child.stdout, child.stderr]) {
    stream.pipe(log, { end: false })
    stream.pipe(process.stdout, { end: false })
  }
  try {
    const code = await new Promise((accept, reject) => {
      child.once('error', reject)
      child.once('close', accept)
    })
    if (aborted) throw new DOMException('Mac 检查中断', 'AbortError')
    if (timedOut || code !== 0)
      throw new Error(step.name + (timedOut ? ' 超时' : ' 退出码 ' + code))
  } finally {
    clearTimeout(timer)
    process.off('SIGTERM', abort)
    process.off('SIGINT', abort)
    log.end()
    await finished(log)
  }
}

function publish(sha, state) {
  command('gh', [
    'api',
    '--method',
    'POST',
    'repos/' + repo + '/statuses/' + sha,
    '-f',
    'context=' + macContext,
    '-f',
    'state=' + state,
    '-f',
    'description=' + macDescription(sha),
  ])
}

export function newerDelivery(common, sha, gitCommand = git) {
  const latest = readRecord(latestPath(common))?.sha
  if (!latest || latest === sha || !/^[0-9a-f]{40}$/.test(latest)) return false
  return (
    gitCommand('rev-parse', 'refs/remotes/origin/main') === latest &&
    gitCommand('merge-base', sha, latest) === sha
  )
}

// Waiters share the outcome of an overlapping attempt, including failure.
// Only the owner status on GitHub can authorize a successful reuse.
export async function scheduledVerification(
  common,
  sha,
  {
    report,
    release = false,
    superseded,
    passed,
    setStatus,
    execute,
    interval,
    before = readRecord(macResultPath(common, sha)),
  },
) {
  const path = macResultPath(common, sha)
  const attempt = randomUUID()
  const result = { sha, attempt, pid: process.pid }
  // Development deliveries coalesce only until admitted. A release must still
  // stop on source drift even after its isolated worktree has started running.
  let started = false
  const shouldStop = () => (!started || release) && superseded()
  function record(state) {
    if (!report) return
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    saveRecord(path, { ...result, state, updatedAt: new Date() })
  }
  return withMacQueue(
    common,
    { kind: 'verify', sha },
    async (run) => {
      const decision = await run('prepare', () => {
        if (report && passed()) return 'reuse'
        const last = readRecord(path)
        if (
          report &&
          last &&
          (last.attempt !== before?.attempt || before?.state === 'pending') &&
          ['failure', 'superseded'].includes(last.state)
        )
          throw Error('同一提交的 Mac 检查未通过，请核对日志后重试 ' + sha)
        started = true
        return 'start'
      })
      if (decision === 'superseded') return decision
      if (decision === 'reuse') {
        console.log('复用 Mac 完整检查 ' + sha)
        return
      }
      const cancelled = new DOMException('更新提交已接替当前 Mac 检查', 'AbortError')
      try {
        record('pending')
        if (report) setStatus('pending')
        await execute(async (step, check) => {
          result.step = step
          const desktop = step !== 'install' && step !== 'verify'
          if ((await run(step, check, { desktop })) === 'superseded' || shouldStop())
            throw cancelled
        })
        if (shouldStop()) throw cancelled
        if (report) setStatus('success')
        record('success')
        console.log('Mac 完整检查通过 ' + sha)
      } catch (error) {
        const replaced = error === cancelled
        if (report) {
          // A completed step that yielded the desktop did not fail.
          if (replaced) result.supersededAt = result.step
          result.failures = error.failures ?? (!replaced && result.step ? [result.step] : [])
          try {
            setStatus(replaced ? 'error' : 'failure')
          } catch {
            console.error('未能登记终态，未通过的检查仍阻止发布')
          }
          record(replaced ? 'superseded' : 'failure')
        }
        if (replaced) return 'superseded'
        throw error
      }
    },
    { superseded: shouldStop, interval },
  )
}

export async function verifyMac(sha, report = false, { queued = false, release = false } = {}) {
  const locks = resolve(git('rev-parse', '--git-common-dir'))
  const superseded = () => (queued || release) && newerDelivery(locks, sha)
  if (superseded()) return 'superseded'
  if (!/^[0-9a-f]{40}$/.test(sha) || git('rev-parse', 'HEAD') !== sha)
    throw new Error('源码 SHA 已变化')
  const before = readRecord(macResultPath(locks, sha)) ?? null
  if (report && macPassed(repo, sha)) {
    console.log('复用 Mac 完整检查 ' + sha)
    return
  }

  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    process.versions.node.split('.')[0] !== '22'
  )
    throw new Error('完整检查需要 Apple Silicon Mac 和 Node 22')
  if (report) {
    if (command('gh', ['api', 'user', '--jq', '.login']).trim() !== repo.split('/')[0])
      throw new Error('仅仓库所有者可以登记 Mac 验证')
    if (
      git(
        'diff',
        '--name-only',
        'HEAD',
        '--',
        'scripts/release',
        'scripts/oss-release.mjs',
        'package.json',
      )
    )
      throw new Error('验证脚本存在未提交改动')
  }
  return scheduledVerification(locks, sha, {
    report,
    release,
    superseded,
    before,
    passed: () => macPassed(repo, sha),
    setStatus: (state) => publish(sha, state),
    execute: async (run) => {
      await withReleaseWorktree(sha, async (source, root) => {
        const checkSource = () => {
          if (
            git('-C', source, 'rev-parse', 'HEAD') !== sha ||
            git('-C', source, 'diff', '--name-only', 'HEAD')
          )
            throw new Error('隔离源码被修改')
        }
        checkSource()
        try {
          await runMacSteps(root, async (step) => {
            await run(step.name, () => runStep(source, root, step))
            checkSource()
          })
        } catch (error) {
          const evidence = join(locks, 'studio-mac-logs', sha)
          mkdirSync(evidence, { recursive: true, mode: 0o700 })
          for (const step of macSteps(root)) {
            const path = join(root, step.name, 'check.log')
            if (existsSync(path)) copyFileSync(path, join(evidence, step.name + '.log'))
          }
          console.error('本机失败日志 ' + evidence)
          throw error
        }
      })
    },
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter((arg) => arg !== '--')
  if (args.some((arg) => arg !== '--report')) throw new Error('仅支持 --report')
  await verifyMac(git('rev-parse', 'HEAD'), args.includes('--report'))
}
