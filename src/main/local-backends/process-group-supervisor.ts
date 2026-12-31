import { spawn, execFile } from 'node:child_process'
import { open, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { Exit, Launch, LocalProcessSupervisor, RunRecord, RunRef } from './process-supervisor'

const run = promisify(execFile)
async function members(group: number) {
  const { stdout } = await run('/bin/ps', ['-axo', 'pid=,pgid=,stat=,pcpu=,rss=,lstart='], {
    timeout: 1800,
    maxBuffer: 4e6,
    env: { LC_ALL: 'C' },
  })
  return stdout
    .trim()
    .split('\n')
    .flatMap((line) => {
      const [pid, g, state, cpu, rss, ...time] = line.trim().split(/\s+/)
      return Number(g) === group && !state.includes('Z')
        ? [{ pid: Number(pid), cpu: Number(cpu), rss: Number(rss) * 1024, started: time.join(' ') }]
        : []
    })
}
function signal(group: number, sig: NodeJS.Signals) {
  if (!Number.isSafeInteger(group) || group < 2) throw Error('无效进程组')
  try {
    process.kill(-group, sig)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
  }
}
export class ProcessGroupSupervisor implements LocalProcessSupervisor {
  async start(input: Launch): Promise<RunRef> {
    const { id, runId, executable, cwd, stdoutPath, port } = input
    const out = await open(stdoutPath, 'ax', 0o600)
    try {
      const err = await open(input.stderrPath, 'ax', 0o600)
      try {
        const child = spawn(executable, input.args, {
          detached: true,
          cwd,
          env: input.env,
          stdio: ['ignore', out.fd, err.fd],
        })
        const exit = new Promise<Exit>((resolve) => {
          child.once('exit', (code, signal) => resolve({ code, signal }))
          child.once('error', () => resolve({ code: 127, signal: null }))
        })
        const pid = child.pid
        if (!pid) throw Error('Node 启动失败')
        child.unref()
        try {
          const leader = (await members(pid)).find((m) => m.pid === pid)
          return {
            id,
            runId,
            executable,
            cwd,
            stdoutPath,
            port,
            pid,
            group: pid,
            started: leader?.started ?? '',
            exit,
          }
        } catch (e) {
          signal(pid, 'SIGKILL')
          throw e
        }
      } finally {
        await err.close()
      }
    } finally {
      await out.close()
    }
  }
  async inspect(ref: RunRef) {
    const rows = await members(ref.group)
    return {
      alive: !!rows.length,
      pids: rows.map((r) => r.pid),
      cpu: rows.reduce((v, r) => v + r.cpu, 0),
      rss: rows.reduce((v, r) => v + r.rss, 0),
    }
  }
  onExit(ref: RunRef, listener: (exit: Exit) => void) {
    let active = true
    void ref.exit?.then((e) => {
      if (active) listener(e)
    })
    return () => {
      active = false
    }
  }
  async stop(ref: RunRef, graceMs: number) {
    const live = async () => {
      const rows = await members(ref.group)
      if (rows.some((m) => m.pid === ref.group && m.started !== ref.started))
        throw Error('进程身份已变化')
      return !!rows.length
    }
    if (!(await live())) return
    for (const [sig, ms] of [
      ['SIGTERM', graceMs],
      ['SIGKILL', 1300],
    ] as const) {
      signal(ref.group, sig)
      const end = Date.now() + ms
      do {
        await delay(100)
        if (!(await live())) return
      } while (Date.now() < end)
    }
    throw Error('未能停止进程组')
  }
  async findLeftovers(records: RunRecord[]) {
    const owned: RunRef[] = [],
      unverified: RunRecord[] = []
    for (const ref of records) {
      const rows = await members(ref.group)
      if (!rows.length) continue
      const leader = rows.find((r) => r.pid === ref.pid)
      const matches = await Promise.all(
        (leader ? [leader] : rows)
          .map(async (m) => {
            if (
              !ref.started ||
              !Number.isFinite(Date.parse(m.started)) ||
              (leader
                ? m.started !== ref.started
                : !(Date.parse(m.started) >= Date.parse(ref.started)))
            )
              return false
            const { stdout } = await run(
              '/usr/sbin/lsof',
              ['-nP', '-a', '-p', String(m.pid), '-d', 'cwd,txt,1', '-Fn'],
              { timeout: 1800 },
            )
            const paths = stdout.split('\n')
            return (
              paths.includes('n' + ref.cwd) &&
              paths.includes('n' + (await realpath(ref.stdoutPath))) &&
              (!leader || paths.includes('n' + (await realpath(ref.executable))))
            )
          })
          .map((p) => p.catch(() => false)),
      )
      ;(matches.every(Boolean) ? owned : unverified).push(ref)
    }
    return { owned, unverified }
  }
}
