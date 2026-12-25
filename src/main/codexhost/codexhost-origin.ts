import { readRelayRoute } from './relay-v2-link'
import { isIP } from 'node:net'
import { hostname, networkInterfaces } from 'node:os'
import type { CodexHostOriginKind } from '../../shared/compute-slots'

export type { CodexHostOriginKind }

/**
 * Where a CodexHost Web server may be reached with its access token.
 *
 * The token grants control of that computer, so plain HTTP is accepted only on networks that are
 * already private or encrypted below HTTP: loopback, RFC 1918 / unique-local LAN addresses, and the
 * Tailscale CGNAT range (WireGuard). Anything else must use HTTPS (relay, Tailscale Serve, public).
 */

export interface CodexHostOrigin {
  origin: string
  kind: CodexHostOriginKind
}

export class CodexHostOriginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CodexHostOriginError'
  }
}

export function parseCodexHostOrigin(input: string): CodexHostOrigin {
  if (input.startsWith('relay-v2://')) {
    try {
      readRelayRoute(input)
      return { origin: input, kind: 'relay-v2' }
    } catch {
      throw new CodexHostOriginError('Relay v2 地址无效')
    }
  }
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new CodexHostOriginError('地址格式无效，请填写 http:// 或 https:// 开头的地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CodexHostOriginError('只支持 http:// 或 https:// 地址')
  }
  if (url.username || url.password) {
    throw new CodexHostOriginError('地址中不能包含用户名或密码')
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    // A pasted login link carries `?token=` / `#token=`; never keep it inside the stored origin.
    throw new CodexHostOriginError('只填写主机地址，不要带路径、参数或登录令牌')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const kind = classifyHost(host)
  if (url.protocol === 'http:' && kind === 'https') {
    throw new CodexHostOriginError('公网地址必须使用 https://，否则访问令牌会以明文传输')
  }
  return { origin: url.origin, kind }
}

function classifyHost(host: string): CodexHostOriginKind {
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback'
  const family = isIP(host)
  if (family === 4) {
    const [a, b] = host.split('.').map(Number)
    if (a === 127) return 'loopback'
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'lan'
    if (a === 100 && b >= 64 && b <= 127) return 'tailscale'
    return 'https'
  }
  if (family === 6) {
    if (host === '::1') return 'loopback'
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return 'lan'
    return 'https'
  }
  if (host.endsWith('.local')) return 'lan'
  return 'https'
}

/** True when an address is one of this computer's own. A relay address cannot be told apart. */
export function isOwnOrigin(origin: string): boolean {
  try {
    if (parseCodexHostOrigin(origin).kind === 'loopback') return true
    if (origin.startsWith('relay-v2:')) return false
    const host = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (isIP(host))
      return Object.values(networkInterfaces()).some((items) =>
        items?.some((item) => item.address.toLowerCase() === host),
      )
    const own = hostname()
      .toLowerCase()
      .replace(/\.local$/, '')
    return !!own && (host === own || host === own + '.local')
  } catch {
    return false
  }
}
