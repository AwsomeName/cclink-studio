/**
 * Studio 应用级网络代理 —— 共享纯函数。
 *
 * 状态所有者：主进程 SettingsService（networkProxy* 三个字段）。
 * 本文件只做解析和校验，不持有状态，主进程与 renderer 共用同一套规则。
 */

/**
 * off = 默认：Studio 不接管任何流量（浏览器按系统设置、子进程原样继承启动环境）。
 * core = ADR 0031 内置 mihomo 内核。旧版保存的 'system' 在读取设置时迁移为 off。
 */
export type NetworkProxyMode = 'off' | 'manual' | 'direct' | 'core'

export const NETWORK_PROXY_MODES: readonly NetworkProxyMode[] = [
  'off',
  'manual',
  'direct',
  'core',
]

export type NetworkProxyScheme = 'http' | 'socks5'

export interface ParsedNetworkProxy {
  scheme: NetworkProxyScheme
  host: string
  port: number
  /** 规范化后的代理 URL，例如 http://127.0.0.1:7890 */
  url: string
}

export type NetworkProxyParseResult =
  | { ok: true; proxy: ParsedNetworkProxy }
  | { ok: false; error: string }

/** 回环地址永远直连：Studio MCP、本地 dev server、CDP 都走 loopback，且带会话 token。 */
export const NETWORK_PROXY_LOOPBACK_BYPASS = ['localhost', '127.0.0.1', '::1'] as const

/** 常见本机代理端口（Clash Verge Rev、Clash/ClashX、mihomo、v2rayN、Surge）。 */
export const LOCAL_PROXY_CANDIDATE_PORTS = [7897, 7890, 7899, 10809, 6152] as const

export function parseNetworkProxyUrl(raw: string): NetworkProxyParseResult {
  const value = raw.trim()
  if (!value) return { ok: false, error: '请填写代理地址，例如 http://127.0.0.1:7890' }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return { ok: false, error: '代理地址格式无效，例如 http://127.0.0.1:7890' }
  }
  const protocol = url.protocol.replace(/:$/, '').toLowerCase()
  const scheme: NetworkProxyScheme | null =
    protocol === 'http' ? 'http' : protocol === 'socks5' || protocol === 'socks5h' ? 'socks5' : null
  if (!scheme) return { ok: false, error: '只支持 http:// 或 socks5:// 代理' }
  if (url.username || url.password) {
    return { ok: false, error: '暂不支持带账号密码的代理地址' }
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    return { ok: false, error: '代理地址只能包含协议、主机和端口' }
  }
  if (!url.port) return { ok: false, error: '请填写代理端口，例如 127.0.0.1:7890' }
  const port = Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: '代理端口无效' }
  }
  const host = url.hostname
  if (!host) return { ok: false, error: '请填写代理主机' }
  return { ok: true, proxy: { scheme, host, port, url: `${scheme}://${url.host}` } }
}

/** 解析用户填写的直连名单（逗号、分号、空白或换行分隔），去重并去掉空项。 */
export function parseNetworkProxyBypass(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((entry) => entry.trim())
        .filter(
          (entry) =>
            entry.length > 0 && entry.length <= 253 && /^[A-Za-z0-9.*:[\]/_-]+$/.test(entry),
        ),
    ),
  ]
}
