/**
 * NetworkProxyController — Studio 应用级代理（L1）。
 *
 * 能力边界：只控制 Studio 自己的流量，不修改系统代理、不开 TUN、不内嵌代理内核。
 * - 内嵌浏览器：对每个 Electron Session 调用 setProxy（含之后新建的 partition）。
 * - 子进程（Agent、Terminal、git、MCP、辅助登录窗口）：通过继承 process.env 中的
 *   HTTP(S)_PROXY / ALL_PROXY / NO_PROXY 生效，只影响此后新启动的进程。
 * - 主进程自身的 Node fetch（CCLink 云服务、IM）不读取这些变量，保持直连。
 *
 * 状态所有者：SettingsService；本控制器只把设置投影到 Electron 与 process.env，
 * 并记录最近一次应用结果供诊断。
 */

import { app, session, type App, type Session } from 'electron'
import { connect } from 'node:net'
import {
  LOCAL_PROXY_CANDIDATE_PORTS,
  NETWORK_PROXY_LOOPBACK_BYPASS,
  parseNetworkProxyBypass,
  parseNetworkProxyUrl,
  type NetworkProxyMode,
  type ParsedNetworkProxy,
} from '../../shared/network-proxy'
import type {
  LocalProxyDetectionResult,
  NetworkProxyStatus,
  NetworkProxyTestEntry,
} from '../../shared/ipc/settings'

export interface NetworkProxySettings {
  networkProxyMode: NetworkProxyMode
  networkProxyUrl: string
  networkProxyBypass: string
}

export { NETWORK_PROXY_SETTING_KEYS } from './network-proxy-keys'

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const

/** 传给 Studio 自己派生的 Electron 辅助窗口进程（登录窗口等）。 */
const CHILD_PROXY_MODE_ENV = 'CCLINK_STUDIO_PROXY_MODE'
const CHILD_PROXY_RULES_ENV = 'CCLINK_STUDIO_PROXY_RULES'
const CHILD_PROXY_BYPASS_ENV = 'CCLINK_STUDIO_PROXY_BYPASS'

export interface ElectronProxyPlan {
  mode: 'system' | 'direct' | 'fixed_servers'
  proxyRules?: string
  proxyBypassRules?: string
}

export interface NetworkProxyPlan {
  mode: NetworkProxyMode
  proxy: ParsedNetworkProxy | null
  electron: ElectronProxyPlan
  /** 值为 undefined 表示删除该变量。 */
  env: Record<string, string | undefined>
  warning?: string
  error?: string
}

/** 纯函数：设置 + 启动时的原始代理环境 → 要应用的方案。 */
/** 内置内核不可用时 Studio 流量指向的地址：discard 端口，连接被拒绝 → 明确失败而不是直连。 */
export const PROXY_CORE_UNAVAILABLE_URL = 'http://127.0.0.1:9'

export interface NetworkProxyPlanOptions {
  /** core 模式下内置内核的本机地址；null 表示内核不可用。 */
  coreUrl?: string | null
}

export function planNetworkProxy(
  settings: NetworkProxySettings,
  originalEnv: Record<string, string | undefined>,
  options: NetworkProxyPlanOptions = {},
): NetworkProxyPlan {
  if (settings.networkProxyMode === 'core') {
    const coreUrl = options.coreUrl ?? null
    const manual = planNetworkProxy(
      {
        ...settings,
        networkProxyMode: 'manual',
        networkProxyUrl: coreUrl ?? PROXY_CORE_UNAVAILABLE_URL,
      },
      originalEnv,
    )
    return {
      ...manual,
      mode: 'core',
      // 状态只展示“内置内核”，端口细节留在诊断里。
      ...(coreUrl ? {} : { error: '内置内核不可用，Studio 走代理的请求会失败（不会改成直连）' }),
    }
  }

  const bypass = [
    ...NETWORK_PROXY_LOOPBACK_BYPASS,
    ...parseNetworkProxyBypass(settings.networkProxyBypass),
  ]
  const uniqueBypass = [...new Set(bypass)]
  const childEnv = (mode: NetworkProxyMode, rules?: string, bypassList?: string) => ({
    [CHILD_PROXY_MODE_ENV]: mode,
    [CHILD_PROXY_RULES_ENV]: rules,
    [CHILD_PROXY_BYPASS_ENV]: bypassList,
  })

  if (settings.networkProxyMode === 'direct') {
    const env: Record<string, string | undefined> = {}
    for (const key of PROXY_ENV_KEYS) env[key] = undefined
    return {
      mode: 'direct',
      proxy: null,
      electron: { mode: 'direct' },
      env: { ...env, ...childEnv('direct') },
    }
  }

  if (settings.networkProxyMode === 'manual') {
    const parsed = parseNetworkProxyUrl(settings.networkProxyUrl)
    if (!parsed.ok) {
      // 绝不静默回退成直连：保持系统行为并把错误暴露给设置页和诊断。
      return {
        ...planNetworkProxy({ ...settings, networkProxyMode: 'off' }, originalEnv),
        mode: 'manual',
        error: `代理未生效：${parsed.error}`,
      }
    }
    const proxy = parsed.proxy
    const noProxy = uniqueBypass.join(',')
    const env: Record<string, string | undefined> = {
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    }
    let warning: string | undefined
    if (proxy.scheme === 'http') {
      for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'] as const) {
        env[key] = proxy.url
        env[key.toLowerCase()] = proxy.url
      }
    } else {
      // Node / Claude Code 只支持 HTTP 代理；SOCKS 只给支持 ALL_PROXY 的命令行工具。
      const socksUrl = `socks5h://${proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host}:${proxy.port}`
      env.HTTP_PROXY = env.http_proxy = undefined
      env.HTTPS_PROXY = env.https_proxy = undefined
      env.ALL_PROXY = env.all_proxy = socksUrl
      warning =
        'SOCKS5 只对内嵌浏览器和 curl 等命令行工具生效，Agent 需要 HTTP 代理（Clash 的混合端口同时支持 HTTP）。'
    }
    const electronBypass = [
      '<local>',
      ...uniqueBypass.map((entry) => (entry === '::1' ? '[::1]' : entry)),
    ].join(';')
    return {
      mode: 'manual',
      proxy,
      electron: { mode: 'fixed_servers', proxyRules: proxy.url, proxyBypassRules: electronBypass },
      env: { ...env, ...childEnv('manual', proxy.url, electronBypass) },
      ...(warning ? { warning } : {}),
    }
  }

  // off（默认）：Studio 不接管。恢复启动时继承的代理变量（不注入、不清除），
  // 删除给辅助窗口的代理标记，Electron 回到 Chromium 默认的系统代理行为。
  const env: Record<string, string | undefined> = {}
  for (const key of PROXY_ENV_KEYS) env[key] = originalEnv[key]
  return {
    mode: 'off',
    proxy: null,
    electron: { mode: 'system' },
    env: { ...env, ...childEnv('off') },
  }
}

export class NetworkProxyController {
  private readonly sessions = new Set<Session>()
  private readonly sessionReady = new WeakMap<Session, Promise<void>>()
  private readonly originalEnv: Record<string, string | undefined> = {}
  private plan: NetworkProxyPlan | null = null
  private appliedAt: string | null = null
  private applyQueue: Promise<void> = Promise.resolve()

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {
    for (const key of PROXY_ENV_KEYS) this.originalEnv[key] = env[key]
  }

  /** 必须在 app ready 之前调用，才能接住所有 partition（含 defaultSession）。 */
  installSessionTracking(electronApp: App = app): void {
    electronApp.on('session-created', (created) => {
      this.sessions.add(created)
      // 实测 Electron 43：在事件回调里同步 setProxy 会被 Session 自身初始化覆盖，
      // 必须推迟一拍再设置；首次导航前用 whenSessionReady 等待它完成。
      const ready = new Promise<void>((resolveTick) => setImmediate(resolveTick)).then(() =>
        this.plan ? this.applyToSession(created, this.plan.electron) : undefined,
      )
      this.sessionReady.set(created, ready)
    })
  }

  /** 新建 Session 的代理设置完成前不要发起首次导航。 */
  whenSessionReady(target: Session): Promise<void> {
    return this.sessionReady.get(target) ?? Promise.resolve()
  }

  apply(
    settings: NetworkProxySettings,
    options: NetworkProxyPlanOptions = {},
  ): Promise<NetworkProxyStatus> {
    const plan = planNetworkProxy(settings, this.originalEnv, options)
    for (const [key, value] of Object.entries(plan.env)) {
      if (value === undefined) delete this.env[key]
      else this.env[key] = value
    }
    this.plan = plan
    if (app.isReady()) this.sessions.add(session.defaultSession)
    const targets = [...this.sessions]
    this.applyQueue = this.applyQueue
      .then(() => Promise.all(targets.map((target) => this.applyToSession(target, plan.electron))))
      .then(() => undefined)
    return this.applyQueue.then(() => {
      this.appliedAt = new Date().toISOString()
      const status = this.getStatus()
      console.log(
        `[NetworkProxy] mode=${status.mode} proxy=${status.proxyUrl ?? '-'} sessions=${status.sessionCount}` +
          (status.error ? ` error=${status.error}` : ''),
      )
      return status
    })
  }

  getStatus(): NetworkProxyStatus {
    const plan = this.plan
    return {
      mode: plan?.mode ?? 'off',
      proxyUrl: plan?.proxy?.url ?? null,
      appliedAt: this.appliedAt,
      sessionCount: this.sessions.size,
      ...(plan?.warning ? { warning: plan.warning } : {}),
      ...(plan?.error ? { error: plan.error } : {}),
    }
  }

  private async applyToSession(target: Session, plan: ElectronProxyPlan): Promise<void> {
    try {
      await target.setProxy(plan)
      await target.forceReloadProxyConfig()
      // 旧的 keep-alive 连接仍会沿用旧路线，切换后必须断开。
      await target.closeAllConnections()
    } catch (error) {
      console.error('[NetworkProxy] 应用到浏览器 Session 失败:', error)
    }
  }
}

export const networkProxyController = new NetworkProxyController()

/**
 * Studio 派生的 Electron 辅助窗口进程（登录窗口）在 app ready 前调用，
 * 让它们沿用主进程当时的代理设置。macOS 上 Chromium 不读 HTTP(S)_PROXY。
 */
export function applyInheritedNetworkProxyToChildApp(electronApp: App, env = process.env): void {
  const mode = env[CHILD_PROXY_MODE_ENV]
  if (mode === 'direct') {
    electronApp.commandLine.appendSwitch('no-proxy-server')
    return
  }
  const rules = env[CHILD_PROXY_RULES_ENV]
  if (mode === 'manual' && rules) {
    electronApp.commandLine.appendSwitch('proxy-server', rules)
    const bypass = env[CHILD_PROXY_BYPASS_ENV]
    if (bypass) electronApp.commandLine.appendSwitch('proxy-bypass-list', bypass)
  }
}

/** 探测本机常见代理端口；只判断端口可连，具体是否为代理由用户确认。 */
export async function detectLocalProxy(
  ports: readonly number[] = LOCAL_PROXY_CANDIDATE_PORTS,
  timeoutMs = 400,
): Promise<LocalProxyDetectionResult> {
  for (const port of ports) {
    if (await isPortOpen('127.0.0.1', port, timeoutMs)) {
      return { found: true, url: `http://127.0.0.1:${port}`, probedPorts: [...ports] }
    }
  }
  return { found: false, probedPorts: [...ports] }
}

function isPortOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const finish = (open: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

export interface NetworkProxyTestTarget {
  label: string
  url: string
}

export const NETWORK_PROXY_TEST_TARGETS: readonly NetworkProxyTestTarget[] = [
  { label: 'Google', url: 'https://www.google.com/generate_204' },
  { label: 'Anthropic API', url: 'https://api.anthropic.com/' },
  { label: 'GitHub', url: 'https://github.com/' },
]

/** 用浏览器默认 Session 的网络栈发请求，结果即内嵌浏览器实际走的路线。 */
export async function testNetworkProxyReachability(
  targets: readonly NetworkProxyTestTarget[] = NETWORK_PROXY_TEST_TARGETS,
  timeoutMs = 8_000,
): Promise<NetworkProxyTestEntry[]> {
  return Promise.all(
    targets.map(async (target) => {
      const started = Date.now()
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await session.defaultSession.fetch(target.url, {
          method: 'HEAD',
          redirect: 'manual',
          signal: controller.signal,
          cache: 'no-store',
        })
        // 任意 HTTP 响应都说明网络可达；401/404 等来自目标站点本身。
        return { ...target, ok: true, status: response.status, durationMs: Date.now() - started }
      } catch (error) {
        const aborted = controller.signal.aborted
        return {
          ...target,
          ok: false,
          durationMs: Date.now() - started,
          error: aborted
            ? `超时（${Math.round(timeoutMs / 1000)} 秒）`
            : error instanceof Error
              ? error.message
              : String(error),
        }
      } finally {
        clearTimeout(timer)
      }
    }),
  )
}
