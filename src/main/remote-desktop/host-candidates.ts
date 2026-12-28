import { isIPv4 } from 'node:net'
import type { CodexHostAddress } from '../../shared/compute-slots'
import { isLanAddress } from '../../shared/hosts'
import { host, type DesktopHostTarget } from '../../shared/ipc/remote-desktop'

interface Sources {
  addresses?: Pick<CodexHostAddress, 'kind' | 'status' | 'address'>[]
  loopback?: boolean
  sshAddresses?: string[]
  hostname?: string | string[]
}

export function desktopHostCandidates({
  addresses = [],
  loopback,
  sshAddresses = [],
  hostname = [],
}: Sources): Pick<DesktopHostTarget, 'candidates' | 'reason'> {
  const candidates = new Set<string>()
  const last = new Set<string>()
  function add(raw: string, ssh = false): void {
    const value = raw.toLowerCase().replace(/^\[([^\]]*:[^\]]*)\]$/, '$1')
    if (!host.safeParse(value).success || value === 'localhost' || value.endsWith('.localhost'))
      return
    if (/^[0-9.]+$/.test(value) && !isIPv4(value)) return
    if (isIPv4(value) && (value.startsWith('127.') || value === '0.0.0.0')) return
    if (value.includes(':')) {
      const canonical = new URL('http://[' + value + ']').hostname
      if (/^\[::(?:1|ffff:7f[0-9a-f]{2}:[0-9a-f]+)?\]$/.test(canonical)) return
    }
    if (value.endsWith('.local') && /(^|\.)xn--/.test(value)) return
    const [a, b] = value.split('.').map(Number)
    if (
      isLanAddress(value) ||
      value.endsWith('.ts.net') ||
      (isIPv4(value) && a === 100 && b >= 64 && b <= 127)
    )
      candidates.add(value)
    else if (ssh) last.add(value)
  }
  const routes = addresses.filter((route) => route.status !== 'blocked')
  const rank = ({ kind, status }: (typeof routes)[number]) =>
    kind === 'lan' || kind === 'tailscale'
      ? status === 'selected'
        ? 0
        : kind === 'lan'
          ? 1
          : 2
      : 3
  for (const route of routes.sort((a, b) => rank(a) - rank(b))) {
    if (route.kind !== 'lan' && route.kind !== 'tailscale' && route.kind !== 'https') continue
    try {
      const name = new URL(route.address).hostname
      if (route.kind !== 'https' || name.endsWith('.ts.net')) add(name)
    } catch {
      // Ignore a malformed origin without losing other direct addresses.
    }
  }
  for (const address of sshAddresses) add(address, true)
  for (const name of [hostname].flat()) if (name.toLowerCase().endsWith('.local')) add(name)
  const kind = (routes.find((route) => route.status === 'selected') ?? routes[0])?.kind
  return {
    candidates: [...candidates, ...last],
    reason: candidates.size
      ? null
      : last.size
        ? 'ssh-public'
        : loopback
          ? 'loopback'
          : kind === 'relay-v2'
            ? 'relay'
            : kind === 'https'
              ? 'public'
              : 'unknown',
  }
}
