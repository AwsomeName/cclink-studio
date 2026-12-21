import type { ChildProcess } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  CclinkAgentHostPhase,
  CclinkAgentHostResult,
  CclinkAgentHostStatus,
} from '../../shared/ipc/cclink-agent-host'
import {
  agentIdentity,
  authorizationFailure,
  localAuthorization,
  pairingReceipt,
} from './cclink-agent-checks'
import {
  placeHostComponents,
  type AgentHostComponents,
  type AgentPackageStore,
} from './cclink-agent-package'
import {
  findRunningAgent,
  hasWorkProcesses,
  listProcesses,
  runAgentCommand,
  spawnAgentDaemon,
  type AgentLaunchTarget,
} from './cclink-agent-process'

const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000
const IDLE_CHECK_INTERVAL_MS = 30_000
/** A request may be queued before its process exists, so recent messages also count as busy. */
const QUIET_BEFORE_SWITCH_MS = 2 * 60 * 1000
const STOP_TIMEOUT_MS = 20_000
/** Quitting Studio does not wait longer; the Agent finishes stopping by itself (see the shim). */
const QUIT_WAIT_MS = 4_000
const EARLY_EXIT_MS = 60_000
const EARLY_EXITS_BEFORE_ROLLBACK = 2
const RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 300_000]

/** Persisted choice and version pointers. Pairing and credentials stay with the Agent. */
interface HostState {
  enabled: boolean
  current: string | null
  previous: string | null
  /** A version that crashed on start; ignored until npm `latest` moves on. */
  skipped: string | null
}

const EMPTY_STATE: HostState = { enabled: false, current: null, previous: null, skipped: null }

export interface CclinkAgentHostDependencies {
  root: string
  supported: boolean
  store: AgentPackageStore
  components: AgentHostComponents
  shimSource: string
  placeComponents?: typeof placeHostComponents
  run?: typeof runAgentCommand
  spawnDaemon?: typeof spawnAgentDaemon
  findRunning?: typeof findRunningAgent
  processes?: typeof listProcesses
  now?: () => number
}

/** Downloads, starts, updates and stops the one Agent that lets other devices use this computer. */
export class CclinkAgentHostService {
  private state: HostState = { ...EMPTY_STATE }
  private phase: CclinkAgentHostPhase = 'disabled'
  private detail: string | null = null
  private pending: string | null = null
  private lastCheckedAt: number | null = null
  private updateError: string | null = null
  private pairing = false
  /** This computer's Agent id in the cloud; known only after the Agent reported it. */
  private agentId: string | null = null
  /** Bumped when the local identity may change, so an older report cannot be applied. */
  private identityGeneration = 0
  private identifying: Promise<void> | null = null
  private child: ChildProcess | null = null
  private startedAt = 0
  private lastMessageAt = 0
  private earlyExits = 0
  private failures = 0
  private disposed = false
  private queue: Promise<unknown> = Promise.resolve()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private updateTimer: ReturnType<typeof setInterval> | null = null
  private idleTimer: ReturnType<typeof setInterval> | null = null

  private readonly run: typeof runAgentCommand
  private readonly spawnDaemon: typeof spawnAgentDaemon
  private readonly findRunning: typeof findRunningAgent
  private readonly processes: typeof listProcesses
  private readonly placeComponents: typeof placeHostComponents
  private readonly now: () => number

  constructor(private readonly deps: CclinkAgentHostDependencies) {
    this.run = deps.run ?? runAgentCommand
    this.spawnDaemon = deps.spawnDaemon ?? spawnAgentDaemon
    this.findRunning = deps.findRunning ?? findRunningAgent
    this.processes = deps.processes ?? listProcesses
    this.placeComponents = deps.placeComponents ?? placeHostComponents
    this.now = deps.now ?? Date.now
  }

  /** Never blocks Studio: everything after reading the saved choice runs in the background. */
  async initialize(): Promise<void> {
    if (!this.deps.supported) return
    this.state = await this.readState()
    if (!this.state.enabled) return
    this.setPhase('starting')
    void this.exclusive(() => this.bringUp())
  }

  getStatus(): CclinkAgentHostStatus {
    return {
      supported: this.deps.supported,
      enabled: this.state.enabled,
      phase: this.phase,
      detail: this.detail,
      version: this.state.current,
      pendingVersion: this.pending,
      lastCheckedAt: this.lastCheckedAt,
      updateError: this.updateError,
      pairing: this.pairing,
      agentId: this.agentId,
    }
  }

  /**
   * Learns which paired host is this computer from the Agent's own ping report (one cloud call);
   * Studio never reads the Agent's files. Needs a downloaded Agent, not a running one.
   */
  async identify(): Promise<CclinkAgentHostStatus> {
    this.identifying ??= this.readIdentity().finally(() => {
      this.identifying = null
    })
    await this.identifying
    return this.getStatus()
  }

  private async readIdentity(): Promise<void> {
    const version = this.state.current
    if (!this.deps.supported || this.disposed || !version) return
    if (!(await this.deps.store.isInstalled(version))) return
    // A pairing or reset during the ping makes its answer stale: ask once more.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const generation = this.identityGeneration
      const result = await this.run(await this.target(version), ['ping', '--json'])
      if (generation !== this.identityGeneration) continue
      const id = agentIdentity(result)
      if (id !== undefined) this.agentId = id
      return
    }
  }

  /**
   * Clears this computer's Agent identity, pairings and sessions (`reset --yes`). Every device
   * paired to it loses access; the old host record stays in the cloud until deleted there.
   */
  async resetPairing(): Promise<CclinkAgentHostResult> {
    if (!this.deps.supported) return this.result('这台电脑的系统暂不支持')
    return this.exclusive(async () => {
      const version = this.state.current
      if (!version || !(await this.deps.store.isInstalled(version)))
        return this.result('这台电脑还没有下载 CCLink Agent，无需重置')
      const running = await this.findRunning()
      if (running && running.pid !== this.child?.pid)
        return this.result(
          running.command.includes(this.deps.root)
            ? '上一次的 Agent 还在退出，请稍后再试'
            : '这台电脑有另一份自行管理的 CCLink Agent 在运行，Studio 不会重置它',
        )
      await this.stopDaemon()
      this.identityGeneration += 1
      this.agentId = null
      const reset = await this.run(await this.target(version), ['reset', '--yes'])
      this.failures = 0
      if (this.active()) await this.start()
      else this.setPhase('disabled')
      return this.result(reset.code === 0 ? null : '未能重置本机配对，请稍后重试')
    })
  }

  async enable(): Promise<CclinkAgentHostResult> {
    if (!this.deps.supported) return this.result('这台电脑的系统暂不支持')
    return this.exclusive(async () => {
      await this.saveState({ enabled: true })
      this.failures = 0
      await this.bringUp()
      return this.result(this.phase === 'failed' ? this.detail : null)
    })
  }

  /** Keeps the pairing, so turning it on again needs no new code. */
  async disable(): Promise<CclinkAgentHostResult> {
    // Recorded before queueing, so a download or start in progress stops at its next step.
    this.state = { ...this.state, enabled: false }
    return this.exclusive(async () => {
      await this.saveState({ enabled: false })
      this.clearTimers()
      await this.stopDaemon()
      this.pending = null
      this.setPhase('disabled')
      return this.result(null)
    })
  }

  async pair(setupCode: string): Promise<CclinkAgentHostResult> {
    return this.exclusive(async () => {
      const { current } = this.state
      if (!this.active() || !current) return this.result('请先开启远程访问')
      if (await this.foreignAgent()) return this.result(this.detail)
      let error: string | null
      this.pairing = true
      try {
        error = await this.submitPairing(await this.target(current), setupCode)
      } finally {
        this.pairing = false
      }
      return this.result(error)
    })
  }

  private async submitPairing(
    target: AgentLaunchTarget,
    setupCode: string,
  ): Promise<string | null> {
    // With an expired identity the CLI switches to first-time setup. That can consume
    // a code in the cloud before the local identity replacement guard rejects it.
    const before = localAuthorization(await this.run(target, ['status', '--json']))
    if (!before) return '无法核实本机授权，未提交配对码。请重试。'
    if (before === 'renew') {
      if (this.child) return '本机授权需要续期，未提交配对码。请在空闲时重启 Agent。'
      await this.start()
      if (!this.child || !this.state.current) return this.detail ?? '续期未完成，未提交配对码。'
      target = await this.target(this.state.current)
      if (localAuthorization(await this.run(target, ['status', '--json'])) !== 'paired')
        return '未能确认续期成功，未提交配对码。'
    }
    if (!this.active()) return '远程访问已关闭'
    const receipt = await this.run(target, ['pair'], `${setupCode}\n`)
    if (!pairingReceipt(receipt)) return pairingError(receipt.output)
    const after = localAuthorization(await this.run(target, ['status', '--json']))
    if (after !== 'paired') return '未能核实新配对和有效凭证，请检查本机 Agent 状态。'
    this.failures = 0
    // First-time pairing creates the identity; a re-pair keeps it. Either way, read it again.
    this.identityGeneration += 1
    void this.identify()
    if (!this.child) await this.start()
    if (!this.active() || !this.child) return this.detail ?? '未能启动 Agent，请检查连接状态。'
    return null
  }

  async checkForUpdate(): Promise<CclinkAgentHostResult> {
    return this.exclusive(async () => {
      if (!this.state.enabled) return this.result('请先开启远程访问')
      await this.downloadLatest()
      return this.result(this.updateError)
    })
  }

  async restart(): Promise<CclinkAgentHostResult> {
    return this.exclusive(async () => {
      if (!this.state.enabled) return this.result('请先开启远程访问')
      this.failures = 0
      if (!this.state.current) await this.bringUp()
      else await this.restartDaemon()
      return this.result(this.phase === 'failed' ? this.detail : null)
    })
  }

  async shutdown(): Promise<void> {
    this.disposed = true
    this.clearTimers()
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, QUIT_WAIT_MS)
    })
    // An identity check still running would otherwise write into the host folder after quit.
    await Promise.race([Promise.all([this.stopDaemon(), this.identifying]), limit])
    clearTimeout(timer)
  }

  private async bringUp(): Promise<void> {
    if (!this.active()) return
    this.scheduleUpdates()
    if (!this.state.current || !(await this.deps.store.isInstalled(this.state.current))) {
      this.setPhase('installing')
      await this.downloadLatest()
      if (!this.pending) {
        if (this.state.current && !(await this.deps.store.isInstalled(this.state.current)))
          await this.saveState({ current: null })
        this.setPhase('failed', this.updateError ?? '没有可用的 Agent 版本')
        return
      }
    } else {
      // Nothing is running yet, so a newer version can be used at once. Offline keeps the current one.
      await this.downloadLatest()
    }
    await this.start()
  }

  private async start(): Promise<void> {
    if (!this.active() || this.child) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (await this.foreignAgent()) return
    await this.adoptPending()
    const version = this.state.current
    if (!version) return
    this.setPhase('starting')
    const missing = await this.placeComponents(this.deps.store, version, this.deps.components)
    const target = await this.target(version)
    const authorization = localAuthorization(await this.run(target, ['status', '--json']))
    if (!this.active()) return
    if (!authorization) {
      this.waitAndRetry('无法读取 Agent 授权状态')
      return
    }
    if (authorization === 'empty') {
      this.setPhase('unpaired')
      return
    }
    // The Agent's own `start` renews credentials and checks them with the cloud; the shim keeps
    // it from launching a background process, which Studio does below.
    const check = await this.run(target, ['start'])
    if (!this.active()) return
    if (check.code !== 0) {
      // start hides the renewal failure. Only a definite rejection from the Agent's
      // own cloud probe can stop retries. Never reset the user's identity here.
      const rejection = authorizationFailure(await this.run(target, ['ping', '--json']))
      if (!this.active()) return
      if (rejection) {
        this.setPhase('failed', rejection)
      } else {
        this.waitAndRetry('暂时无法核验 Agent 授权')
      }
      return
    }
    this.launch(target, version, missing)
  }

  private launch(target: AgentLaunchTarget, version: string, missing: string[]): void {
    const child = this.spawnDaemon(target)
    this.child = child
    this.startedAt = this.now()
    this.lastMessageAt = this.startedAt
    const reader = () => {
      let buffer = ''
      return (chunk: Buffer): void => {
        if (this.child !== child) return
        buffer += chunk.toString('utf8')
        const lines = buffer.split('\n')
        buffer = (lines.pop() ?? '').slice(-4096)
        for (const line of lines) {
          if (line.includes('[Message]')) this.lastMessageAt = this.now()
          // "Online as" only confirms IM login. The remote list depends on the
          // separate presence report; a failed heartbeat has the same prefix.
          if (line.startsWith('[Presence] online failed')) {
            this.setPhase('waiting', '未能向云端上报在线状态，Agent 将自动重试')
          } else if (/^\[Presence\] online reason=\S+\s*$/.test(line)) {
            this.failures = 0
            this.setPhase('online', missing.length ? `不可用：${missing.join('、')}` : null)
            if (!this.agentId) void this.identify()
          }
        }
      }
    }
    child.stdout?.on('data', reader())
    child.stderr?.on('data', reader())
    child.on('message', (message: { type?: string }) => {
      if (message?.type === 'cclink-studio:update-requested') void this.checkForUpdate()
      if (message?.type === 'cclink-studio:restart-requested') void this.restart()
    })
    const ended = (): void => {
      if (this.child !== child) return
      this.child = null
      if (this.active()) void this.exclusive(() => this.recover(version))
    }
    child.once('error', ended)
    child.once('exit', ended)
  }

  // A daemon reporting failed heartbeats has already started. Network failures
  // must not count towards rolling back a newly installed version.
  private async recover(version: string): Promise<void> {
    if (!this.active() || this.child) return
    const early = this.phase === 'starting' && this.now() - this.startedAt < EARLY_EXIT_MS
    this.earlyExits = early ? this.earlyExits + 1 : 0
    const { previous } = this.state
    if (
      this.earlyExits >= EARLY_EXITS_BEFORE_ROLLBACK &&
      previous &&
      previous !== version &&
      (await this.deps.store.isInstalled(previous))
    ) {
      this.earlyExits = 0
      await this.saveState({ current: previous, previous: null, skipped: version })
      this.updateError = `${version} 无法启动，已退回 ${previous}`
      await this.start()
      return
    }
    this.waitAndRetry('Agent 意外停止')
  }

  private async downloadLatest(): Promise<void> {
    try {
      const release = await this.deps.store.latest()
      this.lastCheckedAt = this.now()
      if (release.version === this.state.skipped) return
      this.updateError = null
      if (this.state.skipped) await this.saveState({ skipped: null })
      if (
        release.version === this.state.current &&
        (await this.deps.store.isInstalled(release.version))
      ) {
        // `latest` may have been moved back while a newer download was waiting.
        this.pending = null
        return
      }
      if (release.version === this.pending) return
      await this.deps.store.install(release, (text) => {
        if (this.phase === 'installing') this.detail = text
      })
      const target = await this.target(release.version)
      const probe = await this.run(target, ['--version'])
      if (probe.code !== 0 || !probe.output.includes(release.version)) {
        await this.saveState({ skipped: release.version })
        throw new Error(`${release.version} 无法在这个版本的 Studio 中运行`)
      }
      this.pending = release.version
    } catch (error) {
      this.updateError = error instanceof Error ? error.message : String(error)
    }
  }

  /** Only called while no Agent process of ours is running. */
  private async adoptPending(): Promise<void> {
    if (!this.pending) return
    const { current } = this.state
    const usable = current && (await this.deps.store.isInstalled(current)) ? current : null
    await this.saveState({ current: this.pending, previous: usable })
    this.pending = null
    this.earlyExits = 0
    const keep = [this.state.current, this.state.previous].filter((item) => item !== null)
    await this.deps.store.prune(new Set(keep)).catch(() => undefined)
  }

  private async switchWhenIdle(): Promise<void> {
    if (!this.pending || !this.active()) return
    if (this.child && !(await this.idle())) return
    await this.restartDaemon()
  }

  /** Any doubt counts as busy: an update can wait, a running task must not be cut off. */
  private async idle(): Promise<boolean> {
    const pid = this.child?.pid
    if (!pid || this.now() - this.lastMessageAt < QUIET_BEFORE_SWITCH_MS) return false
    try {
      return !hasWorkProcesses(await this.processes(), pid)
    } catch {
      return false
    }
  }

  private async restartDaemon(): Promise<void> {
    await this.stopDaemon()
    await this.start()
  }

  private async stopDaemon(): Promise<void> {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    const child = this.child
    this.child = null
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.kill('SIGTERM')
    })
  }

  private async foreignAgent(): Promise<boolean> {
    const running = await this.findRunning()
    if (!running || running.pid === this.child?.pid) return false
    if (running.command.includes(this.deps.root)) {
      // Left over from a Studio that just quit; it stops itself within seconds.
      this.waitAndRetry('正在等待上一次的 Agent 退出')
      return true
    }
    this.setPhase(
      'conflict',
      `这台电脑已有一份 CCLink Agent 在运行（PID ${running.pid}）。可以继续自己管理它，或在终端执行 chatcc stop 后再点“重试”。`,
    )
    return true
  }

  /** The preload script lives outside app.asar so that plain Node processes can read it. */
  private async target(version: string): Promise<AgentLaunchTarget> {
    const shimPath = join(this.deps.root, 'agent-host-shim.cjs')
    await mkdir(this.deps.root, { recursive: true, mode: 0o700 })
    await writeFile(shimPath, await readFile(this.deps.shimSource), { mode: 0o600 })
    return { packageRoot: this.deps.store.packageRoot(version), shimPath }
  }

  private waitAndRetry(reason: string): void {
    this.setPhase('waiting', `${reason}，稍后自动重试`)
    this.scheduleRetry()
  }

  private scheduleRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]
    this.failures += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.exclusive(() => this.start())
    }, delay)
    this.retryTimer.unref()
  }

  private scheduleUpdates(): void {
    this.updateTimer ??= setInterval(
      () => void this.exclusive(() => this.downloadLatest()),
      UPDATE_INTERVAL_MS,
    )
    this.idleTimer ??= setInterval(() => {
      if (this.pending) void this.exclusive(() => this.switchWhenIdle())
    }, IDLE_CHECK_INTERVAL_MS)
    this.updateTimer.unref()
    this.idleTimer.unref()
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.updateTimer) clearInterval(this.updateTimer)
    if (this.idleTimer) clearInterval(this.idleTimer)
    this.retryTimer = this.updateTimer = this.idleTimer = null
  }

  private active(): boolean {
    return this.state.enabled && !this.disposed
  }

  private setPhase(phase: CclinkAgentHostPhase, detail: string | null = null): void {
    this.phase = phase
    this.detail = detail
  }

  private result(error: string | null): CclinkAgentHostResult {
    return { success: !error, status: this.getStatus(), ...(error ? { error } : {}) }
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation)
    this.queue = next.catch((error) => {
      console.error('[CCLink Agent] 操作失败:', error)
      if (this.active() && !this.child)
        this.setPhase('failed', error instanceof Error ? error.message : String(error))
    })
    return next
  }

  private async readState(): Promise<HostState> {
    try {
      const saved = JSON.parse(await readFile(this.statePath(), 'utf8')) as Partial<HostState>
      const version = (value: unknown): string | null => (typeof value === 'string' ? value : null)
      return {
        enabled: saved.enabled === true,
        current: version(saved.current),
        previous: version(saved.previous),
        skipped: version(saved.skipped),
      }
    } catch {
      return { ...EMPTY_STATE }
    }
  }

  private async saveState(change: Partial<HostState>): Promise<void> {
    this.state = { ...this.state, ...change }
    await mkdir(this.deps.root, { recursive: true, mode: 0o700 })
    const temporary = `${this.statePath()}.tmp`
    await writeFile(temporary, JSON.stringify(this.state, null, 2), { mode: 0o600 })
    await rename(temporary, this.statePath())
  }

  private statePath(): string {
    return join(this.deps.root, 'state.json')
  }
}

function pairingError(output: string): string {
  if (/could not save its local state|PAIR_LOCAL_COMMIT_FAILED/i.test(output))
    return '云端已受理，但本机未保存配对。请在发码设备核对新增主机，不要重复提交。'
  if (/no longer exists|AGENT_IDENTITY_REPAIR_REQUIRED|Delete the old server/.test(output))
    return '这台电脑以前的配对已在云端失效。请先在发码设备的主机列表中移除旧的这台电脑，再在「管理 Agent」中重置本机配对后重试。'
  // Never relay Agent output to the renderer. It can include the submitted code.
  if (/AGENT_LIMIT|最多可绑定|主机数量已达/.test(output))
    return '发码账号的主机名额已满，请核对已配对设备。'
  if (/已过期|CODE_EXPIRED|setup code (?:has )?expired/i.test(output))
    return '配对码已过期，请在另一台 Studio 或手机上重新生成。'
  if (/已使用|CODE_USED|already used/i.test(output))
    return '该配对码已使用，请先刷新发码设备的主机列表。'
  if (/无效|INVALID_CODE|invalid setup code/i.test(output))
    return '配对码无效，请核对完整配对码和环境后缀。'
  return '未能确认配对，请先刷新发码设备的主机列表，再决定是否重新生成配对码。'
}
