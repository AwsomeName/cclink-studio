import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import type { StartupRequest, StartupStatus } from '../../shared/ipc/compute-slots'
import { savedRoutes } from '../codexhost/codexhost-access'
import { inspectWebInstallation, type Launcher } from '../codexhost/codexhost-desktop-install'
import { launchEnvironment } from '../codexhost/codexhost-desktop'

type LoginApp = Pick<Electron.App, 'isPackaged' | 'getLoginItemSettings' | 'setLoginItemSettings'>
const exec = promisify(execFile)
async function runCli(launcher: Launcher, command: 'on' | 'off' | 'status', signal: AbortSignal) {
  const env = launchEnvironment(launcher.node)
  delete env.CODEXHOST_WEB_SERVICE
  const { stdout } = await exec(launcher.node, [launcher.cli, 'autostart', command], {
    env,
    cwd: homedir(),
    shell: false,
    timeout: 8000,
    signal,
    maxBuffer: 16384,
  })
  return stdout.trim()
}
const unknown: StartupStatus = {
  state: 'unknown',
  routes: 'none',
  message: '未能核实登录项。请检查系统设置后重新检测。',
}
function studioStatus(app: LoginApp): StartupStatus {
  const { openAtLogin, status } = app.getLoginItemSettings()
  if (status === 'requires-approval')
    return { ...unknown, message: '请在系统设置 → 通用 → 登录项与扩展中允许 Studio，再重新检测。' }
  if (status === 'not-found') return unknown
  return { state: openAtLogin ? 'on' : 'off', routes: 'none' }
}

/** No persisted mirror. A change must match a fresh inspection, including saved listeners. */
export class LoginStartup {
  private readonly lifetime = new AbortController()
  private readonly pending = new Map<StartupRequest['target'], Promise<StartupStatus>>()
  constructor(
    private readonly ops = {
      platform: process.platform,
      inspect: inspectWebInstallation,
      routes: savedRoutes,
      cli: runCli,
    },
  ) {}
  dispose() {
    this.lifetime.abort()
  }
  async run(
    request: StartupRequest,
    app: LoginApp,
    trusted: () => boolean,
  ): Promise<StartupStatus> {
    const active = this.pending.get(request.target)
    if (active && request.action === 'inspect') return active
    if (active || this.lifetime.signal.aborted)
      return { ...unknown, message: '登录项正在检查或已关闭，请稍后重新检测。' }
    const operation = this.execute(request, app, trusted)
    this.pending.set(request.target, operation)
    try {
      return await operation
    } finally {
      this.pending.delete(request.target)
    }
  }

  private async execute(
    request: StartupRequest,
    app: LoginApp,
    trusted: () => boolean,
  ): Promise<StartupStatus> {
    const { signal } = this.lifetime
    const unavailable = (message: string): StartupStatus => ({
      state: 'unsupported',
      routes: 'none',
      message,
    })
    if (this.ops.platform !== 'darwin') return unavailable('当前仅支持 macOS 登录项。')
    try {
      let read: () => Promise<StartupStatus>
      let write: (enable: boolean) => Promise<unknown>
      if (request.target === 'studio') {
        if (!app.isPackaged)
          return unavailable('请在已安装的 Studio 应用中设置登录项，开发模式不会注册 Electron。')
        read = async () => studioStatus(app)
        write = async (enable) => app.setLoginItemSettings({ openAtLogin: enable })
      } else {
        const { launcher, conflict } = await this.ops.inspect()
        if (!launcher || conflict || launcher.cli.includes('/_npx/'))
          return unavailable('请在组件管理中检查 CodexHost，登录自启需要与当前服务一致的持久安装。')
        read = async () => {
          const value = await this.ops.cli(launcher, 'status', signal)
          if (value !== 'on' && value !== 'off')
            return { ...unknown, message: '无法读取自启状态，请检查 CodexHost 是否支持登录自启。' }
          const { lan, relay } = await this.ops.routes()
          const routes =
            lan === 'blocked' || relay === 'blocked'
              ? 'blocked'
              : lan === 'saved'
                ? relay === 'saved'
                  ? 'both'
                  : 'lan'
                : relay === 'saved'
                  ? 'relay'
                  : 'none'
          return { state: value, routes }
        }
        write = (enable) => this.ops.cli(launcher, enable ? 'on' : 'off', signal)
      }
      const current = await read()
      if (
        request.action === 'inspect' ||
        current.state === 'unknown' ||
        current.state === 'unsupported'
      )
        return current
      const enable = request.action === 'enable'
      if (enable && current.routes === 'blocked')
        return { ...current, message: '请先在 CodexHost 核对自定义网络入口。' }
      if (current.routes !== request.routes)
        return { ...current, message: '已保存的访问入口有变化，请重新核对。' }
      const expected = enable ? 'on' : 'off'
      if (current.state === expected) return current
      if (signal.aborted || !trusted()) return unknown
      try {
        await write(enable)
      } catch {
        /* A timeout can still have changed the login item. Read it back once. */
      }
      const actual = await read()
      return actual.state === expected || actual.message
        ? actual
        : { ...actual, message: '未完成更改，已显示重新读取的状态。请核对系统登录项。' }
    } catch {
      return unknown
    }
  }
}
