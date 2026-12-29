import { execFile } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type {
  AccessAction,
  AccessEndpoint,
  AccessRoute,
  AccessStatus,
  RouteStates,
} from '../../shared/codexhost-access'
import { encodeAccessQr } from './codexhost-access-qr'
import { hostLaunchEnvironment } from './codexhost-desktop'
import { inspectWebInstallation, type Launcher } from './codexhost-desktop-install'
import {
  discoverLocalCodexHost,
  readLocalCodexHostToken,
  requireSafeEntry,
  LocalCodexHostDiscoveryFailure,
} from './codexhost-local-discovery'
import { parseCodexHostConnection } from './codexhost-connection-input'
import { parseCodexHostOrigin } from './codexhost-origin'

const OFFICIAL = 'relay.chost.dev'
const exec = promisify(execFile)
type Inspection = Awaited<ReturnType<typeof inspectWebInstallation>>
const accessReply = z.object({
  result: z.object({
    ok: z.literal(true),
    value: z.object({
      secret: z
        .string()
        .min(16)
        .max(512)
        .regex(/^[A-Za-z0-9._~-]+$/),
      networkUrls: z.array(z.object({ kind: z.string(), url: z.string().max(512) })).max(128),
      background: z.object({ lan: z.boolean() }).optional(),
      relay: z
        .object({
          kind: z.string(),
          enabled: z.boolean(),
          officialHost: z.string(),
          protocol: z.enum(['v1', 'v2']).optional(),
          state: z.object({ status: z.string(), url: z.string().optional() }),
        })
        .optional(),
    }),
  }),
})
type Access = z.infer<typeof accessReply>['result']['value']

// The local Web management call used by 'web pair'. No remote URL, proxy,
// redirects, arbitrary methods or arguments. Never called by passive discovery.
export async function readWebAccess(launcher: Launcher, signal: AbortSignal): Promise<Access> {
  const ready = await discoverLocalCodexHost()
  if (
    !ready ||
    ready.version !== launcher.version ||
    !/^http:\/\/(127\.0\.0\.1|\[::1\]|localhost):\d+$/.test(ready.origin)
  )
    throw new Error()
  const current = await readLocalCodexHostToken(ready.origin)
  if (current.version !== ready.version) throw new Error()
  const url = new URL(current.origin)
  const body = JSON.stringify({
    type: 'client-request',
    rpcId: 'studio-web-access',
    method: 'codexhost/accessTokenGet',
    payload: { args: {} },
  })
  const text = await new Promise<string>((resolve, reject) => {
    const req = request(
      {
        hostname: url.hostname === '[::1]' ? '::1' : '127.0.0.1',
        port: Number(url.port),
        path: '/api/codexhost/accessTokenGet',
        method: 'POST',
        agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        headers: {
          Host: url.host,
          Authorization: 'Bearer ' + current.token,
          'Content-Type': 'application/json',
        },
      },
      (res) => {
        res.on('error', reject)
        if (res.statusCode !== 200) {
          res.destroy()
          reject(new Error())
          return
        }
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          data += chunk
          if (data.length > 65536) res.destroy(new Error())
        })
        res.on('end', () => resolve(data))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
  const access = accessReply.parse(JSON.parse(text)).result.value
  if (access.secret === current.token) throw new Error()
  return access
}

export function accessEndpoints(access: Access): AccessEndpoint[] {
  const endpoints: AccessEndpoint[] = []
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((ip) => ip && !ip.internal)
    .map((ip) => ip?.address)
  for (const item of access.networkUrls) {
    if (item.kind !== 'lan' && item.kind !== 'relay') continue
    let parsed
    try {
      parsed = parseCodexHostOrigin(item.url)
    } catch {
      // A public or unsupported interface must not hide other valid interfaces.
      continue
    }
    const { origin, kind } = parsed
    if (endpoints.some((e) => e.origin === origin)) continue
    const url = new URL(origin)
    if (item.kind === 'lan') {
      if (kind !== 'lan' || url.protocol !== 'http:' || !ips.includes(url.hostname)) continue
    } else {
      const relay = access.relay
      if (
        !relay?.enabled ||
        relay.protocol === 'v2' ||
        relay.kind !== 'official' ||
        relay.officialHost !== OFFICIAL ||
        relay.state.status !== 'connected' ||
        relay.state.url !== item.url ||
        !/^https:\/\/[a-z0-9-]+\.r\.chost\.dev$/.test(origin)
      )
        continue
    }
    endpoints.push({ route: item.kind, origin })
  }
  return endpoints
}

// Web restores all saved listeners on cold start. Describe them before consent,
// and re-read the file at execution time. Never edit CodexHost's own settings.
const blocked: RouteStates = { lan: 'blocked', relay: 'blocked' }
export async function savedRoutes(): Promise<RouteStates> {
  const root = join(homedir(), '.codexhost'),
    dir = join(root, 'web'),
    file = join(dir, 'service.json')
  try {
    for (const folder of [root, dir]) await requireSafeEntry(folder, 'directory', process.getuid!())
    await requireSafeEntry(file, 'file', process.getuid!())
    if ((await lstat(file)).size > 65536) return blocked
    const s = z
      .object({
        host: z.string().optional(),
        publicUrl: z.string().optional(),
        relayEnabled: z.boolean().optional(),
        relayProtocol: z.enum(['v1', 'v2']).optional(),
        relayV2Url: z.string().optional(),
        relayKind: z.enum(['official', 'self-hosted']).optional(),
        relayHost: z.string().optional(),
      })
      .parse(JSON.parse(await readFile(file, 'utf8')))
    const local = s.host === undefined || ['127.0.0.1', 'localhost', '::1'].includes(s.host)
    if (s.publicUrl || (!local && s.host !== '0.0.0.0')) return blocked
    if (s.relayProtocol === 'v2' || (!s.relayProtocol && s.relayV2Url))
      return { lan: 'blocked', relay: 'v2' }
    const custom = s.relayKind === 'self-hosted' || (s.relayHost && s.relayHost !== OFFICIAL)
    if (custom && s.relayEnabled) return blocked
    return {
      lan: local ? 'off' : 'saved',
      relay: custom ? 'blocked' : s.relayEnabled ? 'saved' : 'off',
    }
  } catch (error) {
    if (error instanceof LocalCodexHostDiscoveryFailure && error.code === 'NOT_FOUND')
      return { lan: 'off', relay: 'off' }
    return blocked
  }
}

// The npm script inserts --node/--host-runtime/--web-runtime right after `web`, so the
// native launcher no longer sees `pair` (or `--pair`) as the subcommand and rejects it
// ("Unknown web option"). Call the verified native launcher with `web pair` first and
// the same runtime paths the npm script would supply.
export function pairArguments(launcher: Launcher, route: AccessRoute): string[] {
  return [
    'web',
    'pair',
    '--node',
    launcher.node,
    '--host-runtime',
    launcher.runtime,
    '--web-runtime',
    join(dirname(launcher.runtime), 'web-server.mjs'),
    ...(route === 'lan' ? ['--lan'] : ['--relay', OFFICIAL]),
    '--non-interactive',
    '--json',
  ]
}

export async function pairWeb(launcher: Launcher, route: AccessRoute, signal: AbortSignal) {
  const env = await hostLaunchEnvironment(launcher.node)
  signal.throwIfAborted()
  delete env.CODEXHOST_WEB_SERVICE
  const { stdout } = await exec(launcher.binary, pairArguments(launcher, route), {
    cwd: homedir(),
    env,
    timeout: 90000,
    signal,
    maxBuffer: 16384,
    shell: false,
  })
  const parsed = parseCodexHostConnection({ kind: 'paste', text: stdout })
  if (!parsed.ok || !parsed.fromPairJson) throw new Error()
  return parsed
}

function project(access: Access | null, saved: RouteStates): AccessStatus {
  if (saved.relay === 'v2' || access?.relay?.protocol === 'v2') {
    const endpoints = access ? accessEndpoints(access).filter((e) => e.route === 'lan') : []
    return {
      state: endpoints.length ? 'ready' : 'idle',
      routes: { lan: endpoints.length ? 'ready' : 'blocked', relay: 'v2' },
      endpoints,
      message:
        'Relay v2 由 CodexHost 管理。请在本机 CodexHost 的「设置 → 连接设备」复制现有登录链接，无需切换中转。',
    }
  }
  if (!access) return { state: 'idle', routes: saved }
  const endpoints = accessEndpoints(access)
  const routes: RouteStates = { ...saved }
  // Only the live Web response can make an endpoint copyable.
  if (access.background?.lan || access.networkUrls.some((item) => item.kind === 'lan'))
    routes.lan = 'offline'
  const relay = access.relay
  if (relay && (relay.kind !== 'official' || relay.officialHost !== OFFICIAL))
    routes.relay = 'blocked'
  else if (relay?.enabled) {
    routes.relay = ['connecting', 'missing-certificate'].includes(relay.state.status)
      ? 'connecting'
      : 'offline'
  }
  for (const endpoint of endpoints) routes[endpoint.route] = 'ready'
  // Saved settings can differ from live listeners. A Web restart can restore
  // a dormant route even if Web was running at the time of inspection.
  return { state: endpoints.length ? 'ready' : 'idle', routes, endpoints }
}

const uncertain: AccessStatus = {
  state: 'unknown',
  message: '未核实本机远程入口。服务可能已开启，请刷新状态或在 CodexHost 的「连接设备」检查。',
}

export class CodexHostAccess {
  private readonly lifetime = new AbortController()
  private busy?: AccessAction
  private readingLink = false
  constructor(
    private readonly ops = {
      inspect: inspectWebInstallation,
      read: readWebAccess,
      pair: pairWeb,
      saved: savedRoutes,
    },
    private readonly platform = process.platform,
  ) {}
  dispose(): void {
    this.lifetime.abort()
  }
  async run(
    input: AccessAction,
    trusted: () => boolean,
    write: (link: string) => boolean,
  ): Promise<AccessStatus> {
    if (this.platform !== 'darwin') return { state: 'unsupported' }
    const signal = this.lifetime.signal
    const valid = () => !signal.aborted && trusted()
    if (!valid()) return uncertain
    // Relay provisioning can take a minute. A verified LAN link stays usable
    // while it runs. A LAN change, on the other hand, may restart Web.
    const usesLink = input.action === 'copy' || input.action === 'qr'
    const parallelLink =
      this.busy?.action === 'enable' &&
      this.busy.route === 'relay' &&
      usesLink &&
      input.route === 'lan'
    if (this.readingLink || (this.busy && !parallelLink)) return { state: 'busy' }
    if (parallelLink) this.readingLink = true
    else this.busy = input
    try {
      const check = await this.ops.inspect()
      if (!valid()) return uncertain
      if (check.conflict) return { state: 'conflict' }
      if (!check.launcher) return { state: 'missing' }
      const launcher = check.launcher
      if (input.action === 'inspect' && check.web) return { state: 'unchecked' }
      const current = check.web ? await this.ops.read(launcher, signal) : null
      if (!valid()) return uncertain
      const saved = await this.ops.saved()
      if (!valid()) return uncertain
      const status = project(current, saved)
      if (status.routes?.relay === 'v2' && (!usesLink || input.route !== 'lan')) return status
      if (usesLink) {
        const target = status.endpoints?.find(
          (e) => e.route === input.route && e.origin === input.origin,
        )
        if (!target || !current)
          return {
            ...status,
            message:
              input.action === 'qr'
                ? '入口已变化，未能生成二维码。请刷新状态后重试。'
                : '入口已变化，未复制。请核对当前状态。',
          }
        const link = target.origin + '/#token=' + encodeURIComponent(current.secret)
        const parsed = parseCodexHostConnection({ kind: 'paste', text: link })
        if (!parsed.ok || parsed.token !== current.secret || parsed.origin !== target.origin)
          return uncertain
        if (input.action === 'qr')
          return valid() ? { ...status, qr: encodeAccessQr(link) } : uncertain
        try {
          if (valid() && write(link)) return { ...status, copied: true }
        } catch {
          /* never return clipboard errors */
        }
        return { ...status, message: '未能确认复制成功，请重试。' }
      }
      if (input.action !== 'enable') return status
      const other = input.route === 'lan' ? 'relay' : 'lan'
      const target = status.routes?.[input.route]
      if (target === 'ready' || target === 'connecting' || target === 'offline') return status
      if (target === 'blocked' || (input.route === 'lan' && !input.restartConfirmed)) {
        return {
          ...status,
          message: '当前网络配置不允许本次开启。请检查 CodexHost 的「连接设备」。',
        }
      }
      if (status.routes?.[other] === 'saved' && input.restore !== other) {
        return { ...status, message: '启动服务还会恢复另一个入口。请核对并确认后再开启。' }
      }
      let pair: Awaited<ReturnType<typeof pairWeb>> | undefined
      try {
        pair = await this.ops.pair(launcher, input.route, signal)
      } catch {
        /* No replay. Check whether the server applied the request. */
      }
      if (!valid()) return uncertain
      const after: Inspection = await this.ops.inspect()
      if (
        !valid() ||
        after.conflict ||
        after.launcher?.runtime !== launcher.runtime ||
        after.launcher.version !== launcher.version
      )
        return uncertain
      if (!after.web) {
        // Nothing started: keep the known routes so the user can retry instead of a dead end.
        const idle = project(null, await this.ops.saved())
        if (!valid()) return uncertain
        return {
          ...idle,
          message:
            (input.route === 'lan' ? '局域网' : '官方加密中转') +
            '未能开启：CodexHost 没有启动 Web 服务。请重试，或在本机 CodexHost 的「连接设备」检查。',
        }
      }
      const observed = await this.ops.read(launcher, signal)
      const next = project(observed, await this.ops.saved())
      if (!valid()) return uncertain
      if (
        pair &&
        (observed.secret !== pair.token ||
          !next.endpoints?.some((e) => e.origin === pair.origin && e.route === input.route))
      ) {
        // A mismatched pairing response cannot invalidate the independent route.
        next.endpoints = next.endpoints?.filter((e) => e.route !== input.route)
        if (next.routes) next.routes[input.route] = 'unknown'
        if (!next.endpoints?.length) next.state = 'unknown'
      }
      if (next.routes?.[input.route] !== 'ready') {
        next.message =
          (input.route === 'lan' ? '局域网' : '官方加密中转') + '入口尚未核实，请稍后刷新状态。'
      }
      return next
    } catch {
      // Child/RPC errors can contain raw links. Do not forward or log them.
      return uncertain
    } finally {
      if (parallelLink) this.readingLink = false
      else this.busy = undefined
    }
  }
}
