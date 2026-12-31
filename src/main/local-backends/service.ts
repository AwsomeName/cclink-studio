import { randomUUID } from 'node:crypto'
import type {
  LocalChange,
  LocalInput,
  LocalResult,
  LocalSnapshot,
} from '../../shared/ipc/local-backends'
import {
  stateLabels,
  type BackendItem,
  type BackendState,
  type LocalBackendConfig as Config,
} from '../../shared/local-backends'
import type { LocalSites } from '../browser/local-site'
import type { ProjectScope } from '../workspace/project-scope'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { BackendStore } from './store'
import { BackendLogs } from './logs'
import { ProcessGroupSupervisor } from './process-group-supervisor'
import type { LocalProcessSupervisor, RunRef, Exit } from './process-supervisor'
import { busy, conflict, listeners, type Listener } from './port-guard'
import { childEnv, nodeAdapter, prepare, variables } from './runtimes/node'

type Spaces = Pick<
  WorkspaceStateService,
  'isLocalProjectOpen' | 'listOpenLocalProjects' | 'onLocalProjectsChanged' | 'hostingIdentity'
>
type State = Omit<BackendItem, keyof Config>
type Session = {
  view: State
  queue: Promise<unknown>
  run?: { ref: RunRef; config: Config; abort: AbortController; detach: () => void }
  misses: number
  retry?: NodeJS.Timeout
  poll?: NodeJS.Timeout
  slot?: NodeJS.Timeout
  manual: boolean
}
class Problem extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly command?: string,
    readonly fingerprint?: string,
  ) {
    super(message)
  }
}
function pendingChange(running: Config, saved: Config) {
  return (
    running.approved?.fingerprint !== saved.approved?.fingerprint ||
    running.port !== saved.port ||
    running.health?.path !== saved.health?.path ||
    running.open.mode !== saved.open.mode ||
    running.open.path !== saved.open.path
  )
}
/** Isolated pages only reach 127.0.0.1, so ::1 is the last choice. */
function preferred(owners: Listener[]) {
  return owners.find((l) => l.host !== '[::1]') ?? owners[0]
}
function check(current: () => boolean) {
  if (!current()) throw new Problem('workspace', '项目已切换或关闭，请重新操作')
}
export type Approval = { revision?: number; fingerprint?: string; summary: string[] }
export class LocalBackendService {
  private store: BackendStore
  private logs: BackendLogs
  private sessions = new Map<string, Session>()
  private pending = new Map<string, Config>()
  private slots = 0
  private closing = false
  private unavailable = '本地服务初始化中'
  private unsubscribe?: () => void
  private init?: Promise<void>
  private timer?: NodeJS.Timeout
  constructor(
    dir: string,
    private spaces: Spaces,
    private isProject: (root: string) => boolean,
    private sites: () => LocalSites | null | undefined,
    private notify: (change: LocalChange) => void,
    private processes: LocalProcessSupervisor = new ProcessGroupSupervisor(),
  ) {
    this.store = new BackendStore(dir)
    this.logs = new BackendLogs(dir)
  }
  start(window?: Electron.BrowserWindow | null) {
    if (process.platform !== 'darwin') {
      this.unavailable = '一期仅支持 macOS'
      return
    }
    const begin = () => {
      clearTimeout(this.timer)
      window?.webContents.removeListener('did-finish-load', begin)
      if (!this.closing)
        this.init ??= this.initialize().catch(() => {
          this.unavailable = '托管文件损坏、版本过高或无法核实残留，已保留原文件并暂停托管'
        })
    }
    this.timer = setTimeout(begin, 5000)
    window?.webContents.once('did-finish-load', begin)
    this.unsubscribe = () => window?.webContents.removeListener('did-finish-load', begin)
    if (!window || !window.webContents.isLoading()) begin()
  }
  private async initialize() {
    await this.store.load()
    const { owned, unverified } = await this.processes.findLeftovers(this.store.records)
    await Promise.all(
      owned.map(async (ref) => {
        try {
          await this.processes.stop(ref, 8000)
        } catch {
          unverified.push(ref)
        }
      }),
    )
    for (const r of [...this.store.records]) {
      if (unverified.includes(r)) {
        const s = this.session(r.id)
        s.view = {
          ...s.view,
          state: 'blocked',
          code: 'LEFTOVER_UNVERIFIED',
          reason: '无法核实残留进程 PID ' + r.pid + '，请人工处理',
        }
      } else await this.store.record(r.id)
    }
    if (this.closing) return
    this.unavailable = ''
    this.unsubscribe = this.spaces.onLocalProjectsChanged(({ opened, closed }) => {
      for (const root of closed) void this.close(root)
      for (const root of opened) void this.opened(root)
    })
    for (const root of this.spaces.listOpenLocalProjects()) void this.opened(root)
  }
  private async opened(root: string) {
    if (!this.isProject(root)) return
    this.notify({ root })
    const identity = await this.spaces.hostingIdentity(root).catch(() => null)
    if (!identity || this.closing || !this.spaces.isLocalProjectOpen(root)) return
    for (const item of this.store.items)
      if (item.project.id === identity && item.autoStart) {
        if (item.project.path !== root) {
          // A copied project must not overwrite the state of the original that is still open.
          if (this.spaces.isLocalProjectOpen(item.project.path)) continue
          this.transition(item, 'blocked', '项目位置已变化，请确认新目录 ' + root, 'PROJECT_MOVED')
          this.notify({ root })
          continue
        }
        // A close may still be collecting logs after the process released its port.
        void this.serial(item.id, async () => {
          if (this.store.items.some((i) => i.id === item.id && i.revision === item.revision))
            this.enqueue(item)
        })
      }
  }
  private async close(root: string) {
    let stopped = 0
    const items = this.store.items.filter((i) => i.project.path === root)
    await Promise.all(
      items.map((item) =>
        this.serial(item.id, async (s) => {
          s.manual = false
          const pid = s.run?.ref.pid
          try {
            await this.halt(item, s)
            s.view.crashes = 0
            if (pid) stopped++
          } catch {
            this.notify({ root, notice: item.name + ' 停止失败' + (pid ? ' · PID ' + pid : '') })
          }
        }),
      ),
    )
    if (stopped) this.notify({ root, notice: '已停止 ' + stopped + ' 个后台' })
  }
  async stop() {
    this.closing = true
    clearTimeout(this.timer)
    this.unsubscribe?.()
    this.pending.clear()
    let timeout: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        Promise.allSettled(
          this.store.items.map((item) => this.serial(item.id, (s) => this.halt(item, s))),
        ),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 12000)
        }),
      ])
    } finally {
      clearTimeout(timeout)
    }
  }
  private session(id: string) {
    let s = this.sessions.get(id)
    if (!s) {
      s = {
        view: { state: 'stopped', crashes: 0, events: [] },
        queue: Promise.resolve(),
        manual: false,
        misses: 0,
      }
      this.sessions.set(id, s)
    }
    return s
  }
  private serial<T>(id: string, job: (s: Session) => Promise<T>) {
    const s = this.session(id)
    const result = s.queue.then(() => job(s))
    s.queue = result.catch(() => {})
    return result
  }
  private transition(item: Config, state: BackendState, reason?: string, code?: string) {
    const v = this.session(item.id).view
    if (v.state === state && v.reason === reason && v.code === code) return
    Object.assign(v, { state, reason, code })
    v.events = [
      new Date().toLocaleTimeString() + ' · ' + (reason || stateLabels[state]),
      ...v.events,
    ].slice(0, 12)
    this.notify({ root: item.project.path })
  }
  private enqueue(item: Config) {
    const s = this.session(item.id)
    if (
      this.closing ||
      s.manual ||
      s.run ||
      s.retry ||
      s.slot ||
      s.view.code === 'LEFTOVER_UNVERIFIED' ||
      !this.spaces.isLocalProjectOpen(item.project.path)
    )
      return
    this.pending.set(item.id, item)
    this.transition(item, 'queued')
    this.pump()
  }
  private pump() {
    while (!this.closing && this.slots < 2 && this.pending.size) {
      const item = this.pending.values().next().value!
      this.pending.delete(item.id)
      const s = this.session(item.id)
      this.slots++
      s.slot = setTimeout(() => this.release(s), 30000)
      void this.serial(item.id, async (session) => {
        try {
          if (
            session.manual ||
            !session.slot ||
            session.run ||
            !this.store.items.some((i) => i.id === item.id && i.revision === item.revision)
          )
            return
          await this.launch(item, session, () => this.spaces.isLocalProjectOpen(item.project.path))
        } finally {
          if (!session.run) this.release(session)
        }
      }).catch(() => {})
    }
  }
  private release(s: Session) {
    if (!s.slot) return
    clearTimeout(s.slot)
    s.slot = undefined
    this.slots--
    this.pump()
  }
  private assertReady() {
    if (this.closing) throw new Problem('closing', 'Studio 正在退出')
    if (this.unavailable) throw new Problem('unavailable', this.unavailable)
  }
  private async launch(item: Config, s: Session, current: () => boolean, accept?: string) {
    this.assertReady()
    if (s.view.code === 'LEFTOVER_UNVERIFIED') throw new Problem(s.view.code, s.view.reason!)
    if (s.run) return
    const { id, project, start, port } = item
    try {
      const info = await prepare(project.path, project.id, start)
      Object.assign(s.view, {
        command: info.command,
        fingerprint: info.fingerprint,
        nodeVersion: info.nodeVersion,
      })
      if (info.fingerprint !== item.approved?.fingerprint) {
        if (accept !== info.fingerprint)
          throw new Problem(
            'COMMAND_CHANGED',
            '命令已变化，请确认后再启动',
            info.command,
            info.fingerprint,
          )
        item = {
          ...item,
          revision: item.revision + 1,
          approved: { fingerprint: info.fingerprint, at: Date.now(), command: info.command },
        }
        check(current)
        await this.store.save(id, item.revision - 1, item)
      }
      if (!info.available)
        throw new Problem('RUNTIME_MISSING', '缺少 Node、包管理器或启动脚本，请修改配置')
      const owner = port && (await busy(port))
      if (owner) throw new Problem('PORT_BUSY', conflict(owner))
      const runId = randomUUID()
      const paths = await this.logs.create(item, runId)
      if (
        !this.isProject(project.path) ||
        (await this.spaces.hostingIdentity(project.path)) !== project.id
      )
        throw new Problem('PROJECT_MOVED', '项目位置或身份已变化')
      const fresh = await prepare(project.path, project.id, start)
      if (fresh.fingerprint !== info.fingerprint || fresh.cwd !== info.cwd || !fresh.available)
        throw new Problem(
          'COMMAND_CHANGED',
          '命令已变化，请重新操作',
          fresh.command,
          fresh.fingerprint,
        )
      check(current)
      this.assertReady()
      const ref = await this.processes.start({
        ...paths,
        id,
        runId,
        executable: start.executable,
        args: fresh.args,
        cwd: info.cwd,
        env: childEnv(start),
        port,
      })
      const detach = this.processes.onExit(ref, (e) => {
        void this.serial(id, () => this.exited(item, s, ref, e)).catch(() =>
          this.transition(item, 'failed', '清理退出进程失败'),
        )
      })
      s.run = { ref, config: item, abort: new AbortController(), detach }
      s.misses = 0
      Object.assign(s.view, { pid: ref.pid, since: Date.now(), healthStatus: undefined })
      this.transition(item, 'starting')
      try {
        await this.store.record(id, ref)
      } catch {
        await this.halt(item, s)
        throw Error('无法保存进程登记')
      }
      this.schedule(item, s, 100)
    } catch (e) {
      const p =
        e instanceof Problem
          ? e
          : new Problem('RUNTIME_MISSING', '启动失败，请检查目录、命令和文件权限')
      this.transition(item, 'blocked', p.message, p.code)
      throw p
    }
  }
  private schedule(item: Config, s: Session, ms: number) {
    const run = s.run
    if (this.closing || !run) return
    s.poll = setTimeout(() => {
      void this.serial(item.id, async () => {
        if (s.run !== run) return
        try {
          await this.sample(item, s)
        } catch {
          this.transition(item, 'unhealthy', '采样失败，请核对进程')
        }
        this.schedule(item, s, s.view.state === 'starting' ? 600 : 3000)
      })
    }, ms)
  }
  private async sample(item: Config, s: Session) {
    const run = s.run!
    await this.logs.collect(item.id)
    const { pids, cpu, rss, alive } = await this.processes.inspect(run.ref)
    if (!alive) return
    const v = s.view
    Object.assign(v, { cpu, rss })
    let ok = true,
      reason: string | undefined
    if (item.port) {
      const all = await listeners(undefined, pids)
      const own = preferred(all.filter((l) => l.port === item.port))
      ok = !!own
      const host = own?.host === '[::1]' ? 'localhost' : '127.0.0.1'
      const address = 'http://' + host + ':' + item.port
      v.address = own ? address + item.open.path : undefined
      if (!own && all.length)
        reason = '实际监听 :' + all[0].port + '，与配置的 :' + item.port + ' 不同'
      if (ok && item.health) {
        const response = await fetch(address + item.health.path, {
          redirect: 'manual',
          signal: AbortSignal.timeout(1600),
        }).catch(() => null)
        v.healthStatus = response?.status
        void response?.body?.cancel().catch(() => {})
        ok = !!response && response.status >= 200 && response.status < 400
      }
    }
    const elapsed = Date.now() - v.since!
    if (ok) {
      s.misses = 0
      if (elapsed >= 60000) v.crashes = 0
      this.transition(item, 'running', item.port ? undefined : '进程运行中，未配置端口')
      this.release(s)
    } else if (
      reason ||
      (v.state === 'starting' && elapsed >= 60000) ||
      (v.state !== 'starting' && ++s.misses >= 3)
    ) {
      this.transition(item, 'unhealthy', reason ?? '监听端口或健康检查未通过')
      this.release(s)
    }
  }
  private async halt(item: Config, s: Session) {
    this.pending.delete(item.id)
    clearTimeout(s.retry)
    s.retry = undefined
    clearTimeout(s.poll)
    this.release(s)
    if (s.view.code === 'LEFTOVER_UNVERIFIED') await this.recheckLeftover(item)
    const run = s.run
    let notice: string | undefined
    if (run) {
      this.transition(item, 'stopping')
      run.abort.abort()
      try {
        await this.processes.stop(run.ref, 8000)
      } catch (e) {
        this.transition(item, 'blocked', e instanceof Error ? e.message : '停止失败', 'STOP_FAILED')
        throw new Problem('STOP_FAILED', s.view.reason!)
      }
      // The group is gone. Later failures must not leave a dead run blocking start and remove.
      run.detach()
      s.run = undefined
      await this.logs.collect(item.id, true).catch(() => {})
      await this.store.record(item.id).catch(() => {})
      const owner = run.ref.port && (await busy(run.ref.port).catch(() => undefined))
      if (owner) notice = '服务已停止，但' + conflict(owner)
    }
    const { events, crashes, state } = s.view
    s.view = { events, crashes, state }
    this.transition(item, 'stopped', notice)
  }
  /** The user may have handled the process since the last check. Never signal an unverified one. */
  private async recheckLeftover(item: Config) {
    const records = this.store.records.filter((r) => r.id === item.id)
    const { owned, unverified } = await this.processes.findLeftovers(records)
    if (unverified.length)
      throw new Problem('LEFTOVER_UNVERIFIED', this.session(item.id).view.reason!)
    for (const ref of owned) await this.processes.stop(ref, 8000)
    await this.store.record(item.id)
  }
  private async exited(item: Config, s: Session, ref: RunRef, e: Exit) {
    if (s.run?.ref !== ref) return
    await this.halt(item, s)
    if (s.manual || this.closing || !this.spaces.isLocalProjectOpen(item.project.path)) return
    if (e.code === 0) {
      this.transition(item, 'stopped', '程序已自行退出')
      return
    }
    const saved = this.store.items.find((i) => i.id === item.id)
    if (!saved || pendingChange(item, saved)) {
      this.transition(item, 'stopped', '运行期间配置已修改，请重新启动')
      return
    }
    const n = ++s.view.crashes
    if (n >= 3) {
      this.transition(item, 'failed', '连续 3 次异常退出，已停止重试')
      return
    }
    this.transition(item, 'backoff', '异常退出，等待重试 ' + n + '/3')
    s.retry = setTimeout(
      () => {
        s.retry = undefined
        this.enqueue(saved)
      },
      n === 1 ? 1000 : 3000,
    )
  }
  private async openPage(item: Config, s: Session) {
    const run = s.run
    if (!run || !s.view.address || s.view.state !== 'running' || !run.ref.port)
      throw new Problem('inactive', '服务未就绪或未配置端口')
    const { port } = run.ref
    const inspect = async () => {
      const { pids } = await this.processes.inspect(run.ref)
      return preferred((await listeners(port)).filter((l) => pids.includes(l.pid)))
    }
    const owner = await inspect()
    if (!owner) throw new Problem('inactive', '监听进程已变化')
    if (run.config.open.mode === 'normal') return s.view.address
    const sites = this.sites()
    if (!sites || owner.host === '[::1]')
      throw new Problem('isolated', '隔离页需要 127.0.0.1 监听和浏览器支持')
    const root = item.project.path
    const url = sites.grant({
      root,
      pid: owner.pid,
      port,
      cookies: true,
      stopped: run.abort.signal,
      valid: () =>
        !run.abort.signal.aborted && s.run === run && this.spaces.isLocalProjectOpen(root),
      verify: async () => {
        if ((await inspect())?.pid !== owner.pid) throw Error('进程变化')
      },
    })
    return url.slice(0, -1) + run.config.open.path
  }
  private find(root: string, identity: string, id: string) {
    const item = this.store.items.find((i) => i.id === id && i.project.id === identity)
    if (!item || (item.project.path !== root && this.spaces.isLocalProjectOpen(item.project.path)))
      throw new Problem('workspace', '本项目无此服务')
    return item
  }
  async approval(root: string, input: LocalInput): Promise<Approval> {
    const identity = await this.spaces.hostingIdentity(root)
    const item = 'id' in input && input.id ? this.find(root, identity, input.id) : undefined
    const config = input.action === 'configure' ? input.draft : item
    if (!config) throw Error('缺少服务配置')
    const stopping = input.action === 'remove' || input.action === 'stop'
    // Stop/remove must still work if the source directory or script has gone away.
    const info =
      stopping && item?.approved
        ? {
            fingerprint: item.approved.fingerprint,
            command: item.approved.command ?? '已登记的服务',
            cwd: root + '/' + item.start.cwd,
          }
        : await prepare(root, identity, config.start)
    return {
      revision: item?.revision,
      fingerprint: info.fingerprint,
      summary: [
        config.name,
        input.action,
        info.command,
        '目录 ' + info.cwd,
        '端口 ' + (config.port ?? '未配置'),
        config.autoStart
          ? '打开项目时自动启动，git pull 带来的新代码会在下次启动时运行。'
          : '手动启动',
      ],
    }
  }
  async workspace(
    scope: ProjectScope,
    input: LocalInput,
    agent = false,
    approval?: Approval,
  ): Promise<LocalResult> {
    try {
      await this.init
      this.assertReady()
      const { root, current } = scope
      check(current)
      await scope.checkOrigin()
      const identity = await this.spaces.hostingIdentity(root)
      const result = await this.execute(root, identity, current, input, agent, approval)
      check(current)
      return { ok: true, value: result }
    } catch (e) {
      if (e instanceof Problem)
        return {
          ok: false,
          code: e.code,
          error: e.message,
          command: e.command,
          fingerprint: e.fingerprint,
        }
      return {
        ok: false,
        code: 'invalid',
        error: '操作失败，请检查项目身份、配置版本、命令及文件权限',
      }
    }
  }
  private async execute(
    root: string,
    identity: string,
    current: () => boolean,
    input: LocalInput,
    agent: boolean,
    approval?: Approval,
  ): Promise<LocalSnapshot> {
    const list = () =>
      this.store.items
        .filter(
          (i) =>
            i.project.id === identity &&
            (i.project.path === root || !this.spaces.isLocalProjectOpen(i.project.path)),
        )
        .map((i) => {
          const s = this.session(i.id)
          return {
            ...i,
            ...s.view,
            pending: !!s.run && pendingChange(s.run.config, i),
          }
        })
    if (input.action === 'list') return { items: list() }
    if (input.action === 'detect') {
      const drafts = await nodeAdapter.detect(root)
      return {
        items: list(),
        drafts,
        notice: drafts.length ? undefined : '未发现可用的 Node 启动脚本，请手动填写',
      }
    }
    const existing = input.id ? this.find(root, identity, input.id) : undefined
    if (input.action === 'configure' && input.preview) {
      if (input.revision !== existing?.revision) throw new Problem('revision', '配置已变化，请刷新')
      const { command, fingerprint } = await prepare(root, identity, input.draft.start)
      return { items: [], preview: { command, fingerprint } }
    }
    const id = input.id ?? randomUUID()
    return this.serial(id, async (s) => {
      this.assertReady()
      let item = input.id ? this.find(root, identity, id) : undefined
      if (approval) {
        const now = await this.approval(root, input)
        if (now.revision !== approval.revision || now.fingerprint !== approval.fingerprint)
          throw new Problem('changed', '确认期间配置或命令已变更，请重新操作')
      }
      check(current)
      if (input.action === 'configure') {
        if (input.revision !== item?.revision) throw new Problem('revision', '配置已变化，请刷新')
        const info = await prepare(root, identity, input.draft.start)
        const { command, fingerprint } = info
        if (
          (!agent && input.acceptFingerprint !== fingerprint) ||
          (approval && approval.fingerprint !== fingerprint)
        )
          throw new Problem('COMMAND_CHANGED', '请核对最新命令', command, fingerprint)
        check(current)
        this.assertReady()
        const config = {
          ...input.draft,
          id,
          project: { id: identity, path: root },
          revision: (item?.revision ?? 0) + 1,
          approved: { command, fingerprint, at: Date.now() },
        }
        await this.store.save(id, item?.revision, config)
        Object.assign(s.view, { command, fingerprint, nodeVersion: info.nodeVersion })
        if (!s.run && s.view.code !== 'LEFTOVER_UNVERIFIED') {
          clearTimeout(s.retry)
          s.retry = undefined
          this.pending.delete(id)
          this.transition(config, 'stopped')
        }
        this.notify({ root })
        return { items: list(), notice: s.run ? '已保存，重启后生效' : '已保存，暂不启动' }
      }
      if (!item) throw new Problem('workspace', '本项目无此服务')
      if (input.action === 'status') {
        s.view.keys = [...(await variables(root, item.envFiles)).keys()]
        return { items: list().filter((i) => i.id === id) }
      }
      if (input.action === 'logs') {
        await this.logs.collect(id)
        return { items: [], ...(await this.logs.read(item, input, agent)) }
      }
      if (input.action === 'open') return { items: [], url: await this.openPage(item, s) }
      if (input.action === 'remove' || input.action === 'stop') {
        s.manual = true
        await this.halt(item, s)
        if (input.action === 'remove') {
          check(current)
          await this.logs.remove(id)
          await this.store.save(id, item.revision)
          this.sessions.delete(id)
          this.notify({ root })
        }
      } else if (input.action === 'start' || input.action === 'restart') {
        if (item.project.path !== root) {
          const info = await prepare(root, identity, item.start)
          if (input.acceptFingerprint !== info.fingerprint)
            throw new Problem(
              'COMMAND_CHANGED',
              '项目已移至 ' + root,
              info.command,
              info.fingerprint,
            )
          item = { ...item, project: { id: identity, path: root } }
        }
        if (input.action === 'restart' && s.run) {
          // Keep the old process serving until the replacement is known to be startable.
          const info = await prepare(root, identity, item.start)
          if (
            info.fingerprint !== item.approved?.fingerprint &&
            info.fingerprint !== input.acceptFingerprint
          )
            throw new Problem(
              'COMMAND_CHANGED',
              '命令已变化，请确认后再重启。当前服务仍在运行',
              info.command,
              info.fingerprint,
            )
          if (!info.available)
            throw new Problem(
              'RUNTIME_MISSING',
              '缺少 Node、包管理器或启动脚本，请修改配置。当前服务仍在运行',
            )
        }
        if (input.action === 'restart' || !s.run || s.view.code === 'STOP_FAILED')
          await this.halt(item, s)
        s.manual = false
        s.view.crashes = 0
        // Once accepted, only closing the project cancels it. Switching away must not
        // turn a restart into a stop.
        await this.launch(
          item,
          s,
          () => this.spaces.isLocalProjectOpen(root),
          input.acceptFingerprint,
        )
      }
      return { items: list() }
    })
  }
}
