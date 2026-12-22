import { getUserDataPathDiagnostics } from '../runtime/user-data-path'
import { hostTarget, verifyHostTree } from '../external-tools/codexhost-bundle'
import { execFile } from 'node:child_process'
import { access, lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { LocalCodexHostDiscoveryFailure, requireSafeEntry } from './codexhost-local-discovery'

const exec = promisify(execFile)
export interface Launcher {
  node: string
  cli: string
  binary: string
  runtime: string
  version: string
}
export interface ProcessInfo {
  pid: number
  parent: number
  file: string
}
interface Service {
  runtime: string
  version: string
  pid: number
}

export async function desktopProcesses(): Promise<ProcessInfo[]> {
  // comm only, never arguments or the process environment.
  const { stdout } = await exec(
    '/bin/ps',
    ['-U', String(process.getuid!()), '-ww', '-o', 'pid=,ppid=,comm='],
    { timeout: 3000, maxBuffer: 4 * 1024 * 1024 },
  )
  const rows: ProcessInfo[] = []
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if (match) rows.push({ pid: Number(match[1]), parent: Number(match[2]), file: match[3]! })
  }
  if (!rows.some((row) => row.pid === process.pid)) throw new Error('process list incomplete')
  return rows
}

async function officialDesktop(home: string): Promise<string | undefined> {
  for (const dir of ['/Applications', join(home, 'Applications')]) {
    for (const name of ['Codex', 'ChatGPT']) {
      const app = join(dir, name + '.app')
      const file = join(app, 'Contents/MacOS', name)
      if (
        !(await access(file, constants.X_OK).then(
          () => true,
          () => false,
        ))
      )
        continue
      if ((await realpath(app)) !== app) return
      await exec(
        '/usr/bin/codesign',
        [
          '--verify',
          '--strict',
          '-R=identifier "com.openai.codex" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',
          app,
        ],
        { timeout: 10000 },
      )
      return file
    }
  }
  return
}

// The current user's global npm installation is the trust boundary. Never execute a
// path supplied by a project, renderer, ready file, shell startup file or PATH.
export async function safeFile(file: string, executable = false): Promise<string> {
  const resolved = await realpath(file)
  if (
    resolved !== file &&
    !(file.startsWith('/opt/homebrew/') && resolved.startsWith('/opt/homebrew/Cellar/')) &&
    !(file.startsWith('/usr/local/') && resolved.startsWith('/usr/local/Cellar/'))
  )
    throw new Error('unexpected link')
  for (let path = resolved; path !== '/'; path = dirname(path)) {
    const stat = await lstat(path)
    if (
      (stat.uid !== 0 && stat.uid !== process.getuid!()) ||
      stat.mode & 0o002 ||
      (stat.mode & 0o020 && stat.gid !== 80) ||
      (path === resolved ? !stat.isFile() || stat.mode & 0o020 : !stat.isDirectory())
    )
      throw new Error('unsafe install')
  }
  if (executable) await access(resolved, constants.X_OK)
  return resolved
}
async function packageVersion(root: string, expected: string): Promise<string> {
  const file = await safeFile(join(root, 'package.json'))
  if ((await lstat(file)).size > 256 * 1024) throw new Error('invalid manifest')
  const data = JSON.parse(await readFile(file, 'utf8'))
  if (
    data.name !== expected ||
    typeof data.version !== 'string' ||
    !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(data.version)
  )
    throw new Error('package mismatch')
  return data.version
}
async function readLauncher(base: string, node: string): Promise<Launcher | undefined> {
  const root = join(base, '@codexhost/cli')
  const platform = '@codexhost/cli-darwin-' + process.arch
  try {
    const version = await packageVersion(root, '@codexhost/cli')
    const cli = await safeFile(join(root, 'bin/codexhost.js'))
    let payload = join(root, 'node_modules', platform)
    if (
      !(await lstat(payload).then(
        () => true,
        () => false,
      ))
    )
      payload = join(base, platform)
    if ((await packageVersion(payload, platform)) !== version) return
    const binary = await safeFile(join(payload, 'bin/codexhost'), true)
    const runtime = await safeFile(join(payload, 'app/host-runtime.mjs'))
    await safeFile(join(payload, 'app/desktop-controller.mjs'))
    return { node: await safeFile(node, true), cli, binary, runtime, version }
  } catch {
    return
  }
}
async function candidates(home: string, service?: Service): Promise<Launcher[]> {
  const prefixes = [
    '/opt/homebrew',
    '/usr/local',
    join(home, '.local'),
    join(home, '.npm-global'),
    join(home, '.npm-packages'),
  ]
  for (const [dir, pattern] of [
    [join(home, '.local'), /^node-v[\d.]+-darwin-(arm64|x64)$/],
    [join(home, '.nvm/versions/node'), /^v[\d.]+$/],
    [join(home, '.volta/tools/image/node'), /^[\d.]+$/],
  ] as const) {
    const entries = await readdir(dir).catch(() => [] as string[])
    for (const name of entries
      .filter((n) => pattern.test(n))
      .sort()
      .reverse()
      .slice(0, 16))
      prefixes.push(join(dir, name))
  }
  const nodes = prefixes.map((p) => join(p, 'bin/node'))
  const fallback = (
    await Promise.all(nodes.map((n) => safeFile(n, true).catch(() => undefined)))
  ).find(Boolean)
  if (!fallback) return []
  const found = await Promise.all(
    prefixes.map(async (prefix, i) => {
      const node = nodes[i]!
      return readLauncher(
        join(prefix, 'lib/node_modules'),
        await access(node, constants.X_OK).then(
          () => node,
          () => fallback,
        ),
      )
    }),
  )
  // A machine started with npm exec may have no global CLI. Only consider the
  // exact currently running installation under npm's private package cache.
  if (service) {
    const cache = join(home, '.npm/_npx')
    const name = service.runtime.slice(cache.length + 1).split('/')[0]
    if (
      /^[0-9a-f]{16}$/.test(name) &&
      service.runtime.startsWith(join(cache, name, 'node_modules') + '/')
    ) {
      const local = await readLauncher(join(cache, name, 'node_modules'), fallback)
      if (
        local &&
        (local.runtime === service.runtime ||
          join(dirname(local.runtime), 'web-server.mjs') === service.runtime)
      )
        found.push(local)
    }
  }
  return found.filter((x): x is Launcher => !!x)
}

async function readService(
  home: string,
  kind: 'shared-host' | 'web-service',
  rows: ProcessInfo[],
): Promise<Service | undefined> {
  const dir = join(home, '.codexhost')
  const path = join(dir, kind + '-ready.json')
  try {
    await requireSafeEntry(dir, 'directory', process.getuid!())
    await requireSafeEntry(path, 'file', process.getuid!())
    if ((await lstat(path)).size > 65536) throw new Error('invalid ready record')
    const { pid, version, runtime, executable } = JSON.parse(await readFile(path, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('invalid service pid')
    const row = rows.find((r) => r.pid === pid)
    if (!row) return
    if (row.file !== executable || typeof version !== 'string' || typeof runtime !== 'string')
      throw new Error('unverified service')
    return { pid, runtime, version }
  } catch (error) {
    if (error instanceof LocalCodexHostDiscoveryFailure && error.code === 'NOT_FOUND') return
    throw error
  }
}
export function sameInstallation(launcher: Launcher, host?: Service, web?: Service): boolean {
  return (
    (!host || (launcher.version === host.version && launcher.runtime === host.runtime)) &&
    (!web ||
      (launcher.version === web.version &&
        join(dirname(launcher.runtime), 'web-server.mjs') === web.runtime))
  )
}

// Several settings rows inspect the same installation on mount. Share only in-flight
// verification, never a previous result across an install, replacement or launch.
let pending: Promise<Launcher | undefined> | undefined
export function managedHostPath() {
  const root = getUserDataPathDiagnostics()?.fixedUserDataPath
  return root ? join(root, hostTarget) : undefined
}
async function managedLauncher(root: string) {
  await verifyHostTree(root)
  const launcher = await readLauncher(join(root, 'lib/node_modules'), join(root, 'bin/node'))
  if (!launcher) throw new Error('无法核验受管的 CodexHost 启动器')
  return launcher
}

export async function requireIdleHost(target: string) {
  const rows = await desktopProcesses()
  if (rows.some((row) => row.file.startsWith(target + '/')))
    throw new Error('CodexHost 正在使用中，请先正常退出再试')
  const item = join(homedir(), 'Library/LaunchAgents/ai.bytepioneer.codexhost.autostart.plist')
  const registered = await lstat(item).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw new Error('未能确认 CodexHost 登录项，请检查系统设置后重试')
    },
  )
  if (registered) throw new Error('请先在 CodexHost 设置中关闭登录自启，再更新或卸载')
}

export async function inspectServices() {
  const home = homedir()
  const rows = await desktopProcesses()
  const [host, web] = await Promise.all([
    readService(home, 'shared-host', rows),
    readService(home, 'web-service', rows),
  ])
  const launchers = await candidates(home, host ?? web)
  const root = managedHostPath()
  let damaged = false
  if (
    root &&
    (await lstat(root).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      },
    ))
  ) {
    try {
      pending ??= managedLauncher(root).finally(() => {
        pending = undefined
      })
      const installed = await pending
      if (installed) launchers.push(installed)
    } catch {
      damaged = true
    }
  }
  const launcher = launchers.find((l) => sameInstallation(l, host, web))
  return { launcher, rows, host, web, damaged, conflict: !launcher && !!(host || web) }
}

export async function inspectWebInstallation() {
  const { launcher, web, conflict } = await inspectServices()
  if (launcher) await safeFile(join(dirname(launcher.runtime), 'web-server.mjs'))
  return { launcher, web, conflict }
}

export async function inspectInstallation() {
  const desktop = await officialDesktop(homedir())
  const { launcher, rows, host, conflict } = await inspectServices()
  const windows = rows.filter((r) =>
    /\/(Codex|ChatGPT)\.app\/Contents\/MacOS\/(Codex|ChatGPT)$/.test(r.file),
  )
  const managed =
    !!host &&
    !!launcher &&
    windows.length === 1 &&
    windows[0]?.file === desktop &&
    rows.some((row) => row.pid === windows[0]?.parent && row.file === launcher.binary)
  return {
    desktop,
    launcher,
    host: !!host,
    conflict,
    running: windows.length > 0,
    managed,
  }
}
