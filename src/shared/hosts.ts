/** SSH host facts shared by main and renderer. A password never appears in any of these types. */
export const HOST_NAME_LIMIT = 80
export const HOST_NOTE_LIMIT = 500
export const MAX_HOSTS = 200

export type HostAuth = 'key' | 'password'
export type HostSource = 'manual' | 'ssh-config'

/** Links to devices owned by CodexHost and CCLink. Their state always stays with the owner. */
export interface HostLinks {
  codexhost?: string
  cclink?: string
}

export interface SshHost {
  id: string
  name: string
  source: HostSource
  /** `Host` entry in ~/.ssh/config. When present, ssh resolves the target through it. */
  alias?: string
  address: string
  port: number
  user?: string
  auth: HostAuth
  hasPassword: boolean
  /** Environment variable carrying the password. The value never leaves main. */
  passwordVariable?: string
  lan: boolean
  production: boolean
  allowAi: boolean
  note: string
  links: HostLinks
  /** Copyable command. References the variable name, never the password. */
  command: string
  createdAt: number
}

export interface SshpassStatus {
  available: boolean
}

export interface CodexHostUsage {
  grantId: string
  machineId: string
  conversationId: string
  callerPath: string
  task: string
  project: string
  source: 'once' | 'full'
}

export interface CodexHostPolicy {
  blockAi: boolean
  production: boolean
  note?: string
}

export interface HostsSnapshot {
  colab?: boolean
  modal?: boolean
  kaggle?: boolean
  hosts: SshHost[]
  sshpass: SshpassStatus
  codexHostUsage?: CodexHostUsage[]
  codexHostPolicies?: Record<string, CodexHostPolicy>
}

export interface SshConfigCandidate {
  alias: string
  address: string
  port: number
  user?: string
  lan: boolean
  imported: boolean
}

export interface SshConfigScan {
  /** `missing` is a normal state: this computer has no ~/.ssh/config yet. */
  state: 'ready' | 'missing' | 'unreadable'
  candidates: SshConfigCandidate[]
  warnings: string[]
}

export interface HostProbeResult {
  reachable: boolean
  latencyMs?: number
  message: string
  checkedAt: number
}

export interface SetupPasswordlessResult {
  host: SshHost
  /** Path of the local public key installed on the remote host (omitted if already authorized). */
  publicKeyPath?: string
  /** True when a new ed25519 key pair was generated on this computer. */
  createdKey: boolean
  /** True when a previously saved password was removed after key login succeeded. */
  passwordCleared: boolean
  /** True when key login already worked before pushing a key. */
  alreadyAuthorized: boolean
}

/** Literal private or link-local address, or a `.local` name. Never resolves DNS (ADR 0036). */
export function isLanAddress(value: string): boolean {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (host.endsWith('.local') && host.length > '.local'.length) return true
  const parts = host.split('.')
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) < 256)) {
    const [a, b] = parts.map(Number)
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    )
  }
  return host.includes(':') && /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host)
}

export const HOST_SCOPE_PREFIX = 'host:'
export const LOCAL_HOST_ID = 'local'

export function hostScope(hostId: string): string {
  return HOST_SCOPE_PREFIX + hostId
}

export function hostIdFromScope(scope: string | undefined): string | undefined {
  return scope?.startsWith(HOST_SCOPE_PREFIX) ? scope.slice(HOST_SCOPE_PREFIX.length) : undefined
}

export function linkedHostKeys(links: HostLinks): string[] {
  return [
    ...(links.codexhost ? ['codexhost:' + links.codexhost] : []),
    ...(links.cclink ? ['cclink:' + links.cclink] : []),
  ]
}

/** Follow explicit links only. Several SSH profiles may refer to the same endpoint. */
export function desktopHostKeys(hosts: readonly SshHost[], key: string): string[] {
  const groups = hosts.map(({ id, links }) => [...linkedHostKeys(links), 'ssh:' + id])
  const keys = new Set([key])
  let size
  do {
    size = keys.size
    for (const group of groups) {
      if (group.some((item) => keys.has(item))) for (const item of group) keys.add(item)
    }
  } while (keys.size !== size)
  const rank = (item: string) =>
    item.startsWith('codexhost:') ? 0 : item.startsWith('cclink:') ? 1 : 2
  return [...keys].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
}
