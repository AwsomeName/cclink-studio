/**
 * ProxyCoreService — ADR 0031 内置 mihomo 内核的唯一生命周期所有者。
 *
 * - 内核二进制来自 RuntimeComponentManager（固定哈希），运行期间持有租约，避免被替换。
 * - 只监听 127.0.0.1；controller 带每次启动随机 secret，只由主进程访问。
 * - 子进程使用最小环境变量：不继承 Studio 的代理变量（否则内核拉订阅会绕回自己）。
 * - 意外退出按退避重启最多 3 次；之后停在 failed，由设置页展示原因。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { ProxyCoreNode, ProxyCoreStatus } from '../../shared/ipc/settings'
import {
  PROXY_CORE_PROVIDER,
  PROXY_CORE_SELECT_GROUP,
  buildProxyCoreConfig,
  parseSubscriptionUrl,
  redactSubscription,
} from './proxy-core-config'

export const PROXY_CORE_SUBSCRIPTION_CREDENTIAL_ID = 'extension:network-proxy:subscription'
const READY_TIMEOUT_MS = 15_000
const MAX_RESTARTS = 3
const RESTART_DELAYS_MS = [1_000, 3_000, 9_000]
const STDERR_TAIL = 4_000

export interface ProxyCoreLease {
  version: string
  executablePath: string
  release(): void
}

export interface ProxyCoreDependencies {
  workDir: string
  /** 当前平台是否提供内核组件。 */
  isAvailable(): boolean
  /** 已安装且校验通过时返回版本号。 */
  installedVersion(): Promise<string | null>
  acquire(): Promise<ProxyCoreLease | null>
  getSubscriptionUrl(): string | null
  saveSubscriptionUrl(url: string): Promise<void>
  clearSubscriptionUrl(): Promise<void>
  spawnProcess?: typeof spawn
  fetchImpl?: typeof fetch
}

type Phase = ProxyCoreStatus['phase']

export class ProxyCoreService {
  private phase: Phase = 'stopped'
  private child: ChildProcess | null = null
  private lease: ProxyCoreLease | null = null
  private mixedPort: number | null = null
  private controllerPort: number | null = null
  private secret = ''
  private error: string | null = null
  private stderrTail = ''
  private restarts = 0
  private restartTimer: NodeJS.Timeout | null = null
  private stopping = false
  private nodeCount = 0
  private selected: string | null = null
  private version: string | null = null
  private operation: Promise<unknown> = Promise.resolve()
  private readonly spawnProcess: typeof spawn
  private readonly fetchImpl: typeof fetch

  constructor(private readonly deps: ProxyCoreDependencies) {
    this.spawnProcess = deps.spawnProcess ?? spawn
    this.fetchImpl = deps.fetchImpl ?? fetch
  }

  /** 本次 Studio 运行期间固定的本机端口；内核重启复用同一端口，Studio 路线无需重排。 */
  async preparePort(): Promise<number> {
    if (this.mixedPort === null) this.mixedPort = await freeLoopbackPort()
    return this.mixedPort
  }

  async getStatus(): Promise<ProxyCoreStatus> {
    const subscription = this.deps.getSubscriptionUrl()
    const parsed = subscription ? parseSubscriptionUrl(subscription) : null
    return {
      available: this.deps.isAvailable(),
      installedVersion: this.deps.isAvailable() ? await this.deps.installedVersion() : null,
      runningVersion: this.phase === 'running' ? this.version : null,
      phase: this.phase,
      subscriptionHost: parsed?.ok ? parsed.host : null,
      mixedPort: this.mixedPort,
      nodeCount: this.nodeCount,
      selected: this.selected,
      restarts: this.restarts,
      ...(this.error ? { error: this.error } : {}),
    }
  }

  start(): Promise<ProxyCoreStatus> {
    return this.serialize(async () => {
      this.restarts = 0
      await this.startOnce()
      return this.getStatus()
    })
  }

  stop(): Promise<ProxyCoreStatus> {
    return this.serialize(async () => {
      await this.stopProcess()
      this.phase = 'stopped'
      this.error = null
      return this.getStatus()
    })
  }

  async saveSubscription(raw: string): Promise<{ success: boolean; error?: string }> {
    const parsed = parseSubscriptionUrl(raw)
    if (!parsed.ok) return { success: false, error: parsed.error }
    await this.deps.saveSubscriptionUrl(parsed.url)
    return { success: true }
  }

  async clearSubscription(): Promise<void> {
    await this.deps.clearSubscriptionUrl()
  }

  async listNodes(): Promise<{ selected: string | null; nodes: ProxyCoreNode[] }> {
    if (this.phase !== 'running') return { selected: null, nodes: [] }
    const group = (await this.controller(
      `/proxies/${encodeURIComponent(PROXY_CORE_SELECT_GROUP)}`,
    )) as {
      now?: string
      all?: string[]
    }
    const all = (await this.controller('/proxies')) as {
      proxies?: Record<string, { history?: Array<{ delay?: number }> }>
    }
    const nodes = (group.all ?? []).map((name) => {
      const history = all.proxies?.[name]?.history ?? []
      const delay = history.at(-1)?.delay
      return { name, ...(delay ? { delayMs: delay } : {}) }
    })
    this.selected = group.now ?? null
    return { selected: this.selected, nodes }
  }

  async selectNode(name: string): Promise<void> {
    if (this.phase !== 'running') throw new Error('内置内核未运行')
    const { nodes } = await this.listNodes()
    if (!nodes.some((node) => node.name === name)) throw new Error('节点不存在')
    await this.controller(`/proxies/${encodeURIComponent(PROXY_CORE_SELECT_GROUP)}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    })
    this.selected = name
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.operation.then(task, task)
    this.operation = next.catch(() => undefined)
    return next
  }

  private async startOnce(): Promise<void> {
    await this.stopProcess()
    this.error = null
    this.stderrTail = ''
    this.nodeCount = 0
    if (!this.deps.isAvailable()) return this.fail('当前平台暂不支持内置代理内核')
    const subscriptionUrl = this.deps.getSubscriptionUrl()
    if (!subscriptionUrl) return this.fail('还没有导入订阅链接')
    const lease = await this.deps.acquire()
    if (!lease) return this.fail('代理内核未安装，请先点“安装内核”')
    this.lease = lease
    this.version = lease.version
    this.phase = 'starting'

    try {
      const mixedPort = await this.preparePort()
      this.controllerPort = await freeLoopbackPort()
      this.secret = randomBytes(24).toString('hex')
      const dir = this.deps.workDir
      await mkdir(join(dir, 'home'), { recursive: true, mode: 0o700 })
      await killStaleProcess(join(dir, 'mihomo.pid'))
      const configPath = join(dir, 'config.yaml')
      await writeFile(
        configPath,
        JSON.stringify(
          buildProxyCoreConfig({
            mixedPort,
            controllerPort: this.controllerPort,
            secret: this.secret,
            subscriptionUrl,
          }),
          null,
          2,
        ),
        { mode: 0o600 },
      )

      const child = this.spawnProcess(lease.executablePath, ['-d', dir, '-f', configPath], {
        cwd: dir,
        env: { HOME: join(dir, 'home'), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.child = child
      const remember = (chunk: Buffer | string): void => {
        this.stderrTail = (this.stderrTail + String(chunk)).slice(-STDERR_TAIL)
      }
      child.stdout?.on('data', remember)
      child.stderr?.on('data', remember)
      child.once('exit', (code, signal) => this.onExit(child, code, signal))
      if (child.pid) await writeFile(join(dir, 'mihomo.pid'), String(child.pid), { mode: 0o600 })

      await this.waitUntilReady(child)
      await this.refreshProviderState()
      this.phase = 'running'
      console.log(
        `[ProxyCore] running version=${this.version} port=${mixedPort} nodes=${this.nodeCount}`,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.stopProcess()
      this.fail(message)
    }
  }

  private async waitUntilReady(child: ChildProcess): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`内核启动失败：${this.lastLogLine() ?? '进程已退出'}`)
      }
      try {
        await this.controller('/version')
        return
      } catch {
        await delay(150)
      }
    }
    throw new Error('内核启动超时')
  }

  private async refreshProviderState(): Promise<void> {
    const provider = (await this.controller(
      `/providers/proxies/${encodeURIComponent(PROXY_CORE_PROVIDER)}`,
    )) as { proxies?: unknown[] }
    this.nodeCount = Array.isArray(provider.proxies) ? provider.proxies.length : 0
    if (this.nodeCount === 0) {
      this.error = `订阅没有解析出可用节点${this.lastLogLine() ? `：${this.lastLogLine()}` : ''}`
    }
    try {
      await this.listNodes()
    } catch {
      // 节点列表只用于展示，失败不影响运行。
    }
  }

  private async controller(path: string, init?: RequestInit): Promise<unknown> {
    if (!this.controllerPort) throw new Error('内置内核未运行')
    const response = await this.fetchImpl(`http://127.0.0.1:${this.controllerPort}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.secret}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) throw new Error(`内核接口返回 ${response.status}`)
    return response.status === 204 ? null : response.json()
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (child !== this.child) return
    this.child = null
    if (this.stopping) return
    const reason = this.lastLogLine() ?? `退出码 ${code ?? signal}`
    console.error(`[ProxyCore] 内核意外退出: ${reason}`)
    this.releaseLease()
    if (this.restarts >= MAX_RESTARTS) {
      this.fail(`内核已停止（已自动重启 ${MAX_RESTARTS} 次）：${reason}`)
      return
    }
    const wait = RESTART_DELAYS_MS[this.restarts] ?? RESTART_DELAYS_MS.at(-1)!
    this.restarts += 1
    this.phase = 'starting'
    this.error = `内核意外退出，${Math.round(wait / 1000)} 秒后自动重启：${reason}`
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.serialize(() => this.startOnce())
    }, wait)
  }

  private async stopProcess(): Promise<void> {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    const child = this.child
    if (child && child.exitCode === null && child.signalCode === null) {
      this.stopping = true
      const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()))
      child.kill('SIGTERM')
      const timedOut = await Promise.race([exited.then(() => false), delay(3_000).then(() => true)])
      if (timedOut) child.kill('SIGKILL')
      this.stopping = false
    }
    this.child = null
    this.controllerPort = null
    this.releaseLease()
    await rm(join(this.deps.workDir, 'mihomo.pid'), { force: true })
  }

  private releaseLease(): void {
    this.lease?.release()
    this.lease = null
  }

  private fail(message: string): void {
    this.phase = 'failed'
    this.error = redactSubscription(message, this.deps.getSubscriptionUrl())
    console.error(`[ProxyCore] ${this.error}`)
  }

  private lastLogLine(): string | null {
    const lines = this.stderrTail
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /level=(error|fatal|warning)|fatal|error/i.test(line))
    const last = lines.at(-1)
    if (!last) return null
    const message = /msg="([^"]*)"/.exec(last)?.[1] ?? last
    return redactSubscription(message, this.deps.getSubscriptionUrl()).slice(0, 300)
  }
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port ? resolvePort(port) : reject(new Error('无法分配本机端口'))))
    })
  })
}

/** Studio 异常退出后残留的内核会占着旧端口；只结束 pid 文件里、且确实是 mihomo 的进程。 */
async function killStaleProcess(pidFile: string): Promise<void> {
  let pid: number
  try {
    pid = Number((await readFile(pidFile, 'utf8')).trim())
  } catch {
    return
  }
  if (!Number.isInteger(pid) || pid <= 1) return
  try {
    const { execFileSync } = await import('node:child_process')
    const command = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' })
    if (/mihomo$/.test(command.trim())) process.kill(pid, 'SIGTERM')
  } catch {
    // 进程已不存在。
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}
