import { isIPv4 } from 'node:net'
import type { CodexHostAddress } from '../../shared/compute-slots'
import { isLanAddress } from '../../shared/hosts'
import { host, type DesktopHostTarget } from '../../shared/ipc/remote-desktop'

interface Sources {
  addresses?: Pick<CodexHostAddress, 'kind' | 'status' | 'address'>[]
  loopback?: boolean
  sshAddresses?: string[]
  hostname?: string
}

export function desktopHostCandidates({
  addresses = [],
  loopback,
  sshAddresses = [],
  hostname,
}: Sources): Omit<DesktopHostTarget, 'device'> {
  const candidates = new Set<string>()
  function add(raw: string): void {
    const value = raw.toLowerCase().replace(/^\[|\]$/g, '')
    if (!host.safeParse(value).success) return
    if (value.endsWith('.local') && /(^|\.)xn--/.test(value)) return
    const [a, b] = value.split('.').map(Number)
    if (
      isLanAddress(value) ||
      value.endsWith('.ts.net') ||
      (isIPv4(value) && a === 100 && b >= 64 && b <= 127)
    )
      candidates.add(value)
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
  sshAddresses.forEach(add)
  if (hostname?.toLowerCase().endsWith('.local')) add(hostname)
  const kind = (routes.find((route) => route.status === 'selected') ?? routes[0])?.kind
  return {
    candidates: [...candidates],
    reason: candidates.size
      ? null
      : loopback
        ? 'loopback'
        : kind === 'relay-v2'
          ? 'relay'
          : kind === 'https'
            ? 'public'
            : 'unknown',
  }
}
