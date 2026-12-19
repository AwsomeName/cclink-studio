import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseCodexHostOrigin } from './codexhost-origin'

/**
 * Finds a CodexHost Web server running on this computer from its own ready file
 * (`~/.codexhost/web-service-ready.json`, written 0600 by CodexHost).
 *
 * The file's login link carries the Web token, which controls this computer. So:
 * - discovery returns only the address and version, never the token;
 * - the token is read again only by {@link readLocalCodexHostToken}, after the user confirms;
 * - the directory and file must be real (no symlinks), owned by this user, and not readable by
 *   others; the address must be loopback and match the login link's origin.
 * Nothing here is called at startup.
 */
export interface LocalCodexHostReady {
  origin: string
  version: string | null
}

export type LocalCodexHostDiscoveryError =
  | 'NOT_FOUND'
  | 'NOT_RUNNING'
  | 'UNSAFE_FILE'
  | 'NOT_LOOPBACK'
  | 'INVALID'

export class LocalCodexHostDiscoveryFailure extends Error {
  constructor(
    readonly code: LocalCodexHostDiscoveryError,
    message: string,
  ) {
    super(message)
    this.name = 'LocalCodexHostDiscoveryFailure'
  }
}

const READY_FILE = 'web-service-ready.json'
const MAX_READY_BYTES = 64 * 1024

export interface LocalCodexHostDiscoveryOptions {
  /** CodexHost data directory; defaults to `~/.codexhost`. */
  directory?: string
  /** Whether a process id is alive; injectable for tests. */
  isProcessAlive?: (pid: number) => boolean
  /** Current user id; null skips the owner check (Windows). */
  uid?: number | null
}

/** Address and version of the local CodexHost, or null when none is running. Never the token. */
export async function discoverLocalCodexHost(
  options: LocalCodexHostDiscoveryOptions = {},
): Promise<LocalCodexHostReady | null> {
  try {
    const { origin, version } = await readReady(options)
    return { origin, version }
  } catch (error) {
    if (
      error instanceof LocalCodexHostDiscoveryFailure &&
      (error.code === 'NOT_FOUND' || error.code === 'NOT_RUNNING')
    ) {
      return null
    }
    throw error
  }
}

/** Re-reads the ready file and returns its token; only after the user confirmed the import. */
export async function readLocalCodexHostToken(
  expectedOrigin: string,
  options: LocalCodexHostDiscoveryOptions = {},
): Promise<{ origin: string; version: string | null; token: string }> {
  const ready = await readReady(options)
  if (ready.origin !== expectedOrigin) {
    throw new LocalCodexHostDiscoveryFailure('INVALID', '本机 CodexHost 地址已变化，请重新检测')
  }
  return ready
}

async function readReady(
  options: LocalCodexHostDiscoveryOptions,
): Promise<{ origin: string; version: string | null; token: string }> {
  const directory = options.directory ?? join(homedir(), '.codexhost')
  const file = join(directory, READY_FILE)
  const uid =
    options.uid === undefined
      ? typeof process.getuid === 'function'
        ? process.getuid()
        : null
      : options.uid
  await requireSafeEntry(directory, 'directory', uid)
  await requireSafeEntry(file, 'file', uid)
  const body = await readFile(file, 'utf8')
  if (body.length > MAX_READY_BYTES) {
    throw new LocalCodexHostDiscoveryFailure('INVALID', 'CodexHost 就绪文件过大')
  }
  let value: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    value = parsed as Record<string, unknown>
  } catch {
    throw new LocalCodexHostDiscoveryFailure('INVALID', 'CodexHost 就绪文件无法识别')
  }
  const pid = value['web_pid'] ?? value['pid']
  const alive = options.isProcessAlive ?? isProcessAlive
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && !alive(pid)) {
    throw new LocalCodexHostDiscoveryFailure('NOT_RUNNING', '本机 CodexHost 未运行')
  }
  const address = typeof value['address'] === 'string' ? value['address'] : ''
  const loginUrl = typeof value['loginUrl'] === 'string' ? value['loginUrl'] : ''
  let origin: string
  let loginOrigin: string
  let token: string | null
  try {
    const parsed = parseCodexHostOrigin(new URL(address).origin)
    if (parsed.kind !== 'loopback') {
      throw new LocalCodexHostDiscoveryFailure('NOT_LOOPBACK', '只能自动接入本机回环地址')
    }
    origin = parsed.origin
    const login = new URL(loginUrl)
    loginOrigin = login.origin
    token = login.searchParams.get('token')
  } catch (error) {
    if (error instanceof LocalCodexHostDiscoveryFailure) throw error
    throw new LocalCodexHostDiscoveryFailure('INVALID', 'CodexHost 就绪文件里的地址无法识别')
  }
  if (loginOrigin !== origin || !token || !/^\S{16,512}$/.test(token)) {
    throw new LocalCodexHostDiscoveryFailure('INVALID', 'CodexHost 就绪文件里的登录信息无法识别')
  }
  const version =
    typeof value['version'] === 'string' && value['version'].length <= 64 ? value['version'] : null
  return { origin, version, token }
}

export async function requireSafeEntry(
  path: string,
  kind: 'directory' | 'file',
  uid: number | null,
): Promise<void> {
  const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      throw new LocalCodexHostDiscoveryFailure('NOT_FOUND', '本机没有运行中的 CodexHost')
    }
    throw new LocalCodexHostDiscoveryFailure('UNSAFE_FILE', 'CodexHost 就绪文件无法读取')
  })
  const typeOk = kind === 'directory' ? stats.isDirectory() : stats.isFile()
  if (stats.isSymbolicLink() || !typeOk) {
    throw new LocalCodexHostDiscoveryFailure('UNSAFE_FILE', 'CodexHost 就绪文件不是普通文件')
  }
  if (uid !== null && stats.uid !== uid) {
    throw new LocalCodexHostDiscoveryFailure('UNSAFE_FILE', 'CodexHost 就绪文件不属于当前用户')
  }
  // Group/other write on the directory, or any group/other access on the file, is unsafe.
  const unsafeBits = kind === 'directory' ? 0o022 : 0o077
  if (uid !== null && (stats.mode & unsafeBits) !== 0) {
    throw new LocalCodexHostDiscoveryFailure('UNSAFE_FILE', 'CodexHost 就绪文件权限过宽')
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
