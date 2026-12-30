import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
import { targetPaths } from './tool-target-paths'
import type { ToolExecutionContext } from './types'

export const spaceDenial =
  '普通 Agent 不能修改页面源码。请从该空间的「个性化设置」打开空间定制 Agent。'
// Native profiles cannot be tightened retroactively. Keep protected roots even
// after disabling an app, and distinguish policies issued before registration.
const projectSources = new Set<string>()
const pending = new Set<string>()
let issued = false
let unreadable = false
const marker = (root: string) => createHash('sha256').update(root).digest('hex') + '.root'
function loadRoots(metadata?: string) {
  projectSources.clear()
  pending.clear()
  issued = false
  unreadable = false
  if (!metadata) return
  let names: string[]
  try {
    names = readdirSync(metadata)
  } catch (e) {
    unreadable = (e as NodeJS.ErrnoException).code !== 'ENOENT'
    return
  }
  try {
    if (realpathSync(metadata) !== metadata) throw Error()
    for (const name of names) {
      if (!name.endsWith('.root')) continue
      const root = readFileSync(join(metadata, name), 'utf8')
      if (root !== resolve(root) || marker(root) !== name) throw Error()
      projectSources.add(join(root, '应用'))
    }
  } catch {
    unreadable = true
  }
}
function requireProtection() {
  if (unreadable) throw Error('无法加载项目应用源码保护，已阻止 Agent 写入和命令')
}
export function protectsProject(root: string) {
  const path = join(root, '应用')
  return (
    !!area &&
    process.platform === 'darwin' &&
    !!protectedSource() &&
    !unreadable &&
    projectSources.has(path) &&
    !pending.has(path)
  )
}
export function registerProjectSource(root: string) {
  requireProtection()
  if (
    !area ||
    overlapsProtectedSource(root) ||
    process.platform !== 'darwin' ||
    !protectedSource() ||
    root !== realpathSync(root) ||
    root === dirname(root) ||
    /[\x00-\x1f]/.test(root)
  )
    throw Error('无法保护项目目录')
  const path = join(root, '应用')
  if (!projectSources.has(path)) {
    // Synchronous registration is serialized with profile construction in main.
    mkdirSync(area.metadata, { recursive: true, mode: 0o700 })
    if (realpathSync(area.metadata) !== area.metadata) throw Error('保护目录异常')
    const tmp = join(area.metadata, randomUUID() + '.tmp')
    writeFileSync(tmp, root, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, join(area.metadata, marker(root)))
    projectSources.add(path)
    if (issued) pending.add(path)
  }
  return protectsProject(root)
}
let binding: (() => string | undefined) | undefined
let area: { parent: string; metadata: string } | undefined
export function bindSpaceSource(getRoot: () => string | undefined, custom?: typeof area) {
  loadRoots(custom?.metadata)
  area = custom
  binding = getRoot
  return () => {
    if (binding === getRoot) {
      binding = undefined
      area = undefined
    }
  }
}

// Always use the fixed space, even for global runs, fully trusted Bots and other projects.
export function protectedSource() {
  // Windows 没有等效沙箱。按产品决定直接放行 Agent，只遵守用户选的权限档位。
  if (process.platform === 'win32') return
  const path = binding?.()
  if (!path) return
  try {
    return join(realpathSync(path), '应用')
  } catch {
    return join(resolve(path), '应用')
  }
}
const fold = (p: string) => resolve(p).normalize('NFC').toLowerCase()
export function withinSource(path: string, source: string) {
  const a = fold(path),
    b = fold(source)
  return a === b || a.startsWith(b + sep)
}
// A second project must never be able to claim another page tree as its own,
// even while the original app is disabled. Reopening the same root is allowed.
export function overlapsProtectedSource(root: string) {
  requireProtection()
  const app = join(root, '应用')
  const overlaps = (path: string) => withinSource(root, path) || withinSource(path, app)
  const personal = protectedSource()
  if (personal && overlaps(personal)) return true
  if (area) {
    if (overlaps(area.metadata) || withinSource(area.parent, app)) return true
    if (withinSource(root, area.parent)) {
      const parts = fold(root)
        .slice(fold(area.parent).length + 1)
        .split(sep)
      if (parts[1] === '应用' || parts.length === 1) return true
    }
  }
  for (const source of projectSources) if (source !== app && overlaps(source)) return true
  return false
}
// Named profiles use the most specific path. A command in a parent workspace
// must not acquire write access to any future child workspace.
export function protectsCustomSpaces(parent: string) {
  return (
    !!area &&
    process.platform === 'darwin' &&
    fold(area.parent) === fold(parent) &&
    !!protectedSource()
  )
}
export function customReadRoots(cwd: string) {
  if (!area) return []
  requireProtection()
  issued = true
  const { parent, metadata } = area
  const child = withinSource(cwd, parent)
    ? resolve(cwd)
        .slice(parent.length + 1)
        .split(sep)[0]
    : undefined
  return [child ? join(parent, child, '应用') : parent, metadata, ...projectSources]
}
export async function assertAgentTarget(path: string, moving = false) {
  const source = protectedSource()
  if (!source) return
  requireProtection()
  const check = (p: string) => {
    for (const app of projectSources)
      if (withinSource(p, app) || (moving && withinSource(app, p))) throw Error(spaceDenial)
    if (area) {
      const { parent, metadata } = area
      if (
        withinSource(p, metadata) ||
        (moving && (withinSource(metadata, p) || withinSource(parent, p)))
      )
        throw Error(spaceDenial)
      if (withinSource(p, parent)) {
        const parts = fold(p)
          .slice(fold(parent).length + 1)
          .split(sep)
        if (parts[1] === '应用' || (moving && parts.length <= 1)) throw Error(spaceDenial)
      }
    }
    if (withinSource(p, source) || (moving && withinSource(source, p))) throw Error(spaceDenial)
  }
  check(path)
  const canonical = await resolveProjectedSymlinkTarget(path)
  check(canonical)
  // Protect aliases of source files without blocking unrelated hard-linked project files.
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  }
  const stat = await lstat(canonical).catch(missing)
  if (!stat?.isFile() || stat.nlink < 2) return
  const roots = area ? [source, area.metadata, ...projectSources] : [source]
  if (area)
    for (const entry of (await readdir(area.parent, { withFileTypes: true }).catch(missing)) ?? [])
      if (entry.isDirectory()) roots.push(join(area.parent, entry.name, '应用'))
  for (const folder of roots.flatMap((r) => [r, join(r, 'space-views')])) {
    if (!(await lstat(folder).catch(missing))?.isDirectory()) continue
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const candidate = await lstat(join(folder, entry.name)).catch(missing)
      if (candidate?.ino === stat.ino && candidate.dev === stat.dev) throw Error(spaceDenial)
    }
  }
}

export async function sourceDenial(request: {
  context: ToolExecutionContext
  toolName: string
  params: Record<string, unknown>
}) {
  if (!protectedSource()) return
  const { context, toolName, params } = request
  const root =
    context.trustedWorkspace?.kind === 'local' ? context.trustedWorkspace.rootPath : undefined
  try {
    for (const p of targetPaths(toolName, params)) {
      await assertAgentTarget(resolve(root || '.', p.trim()), true)
    }
  } catch (error) {
    return error instanceof Error && error.message === spaceDenial
      ? spaceDenial
      : '无法安全核对 Agent 写入路径'
  }
}

// Applied to the process tree, independently of command strings and approval mode.
export function sourceDenyRules(path = protectedSource()) {
  if (!path) return []
  requireProtection()
  issued = true
  const rules = ['(deny file-write* file-link (subpath ' + JSON.stringify(path) + '))']
  for (let p = dirname(path); p !== dirname(p); p = dirname(p))
    rules.push('(deny file-write-unlink (literal ' + JSON.stringify(p) + '))')
  if (area) {
    const ancestors = new Set<string>()
    for (const app of projectSources) {
      rules.push('(deny file-write* file-link (subpath ' + JSON.stringify(app) + '))')
      for (let p = dirname(app); p !== dirname(p); p = dirname(p)) ancestors.add(p)
    }
    for (const p of ancestors)
      rules.push('(deny file-write-unlink (literal ' + JSON.stringify(p) + '))')
    // Let Seatbelt compare the literal path. Its raw #"..." regex syntax
    // does not accept JSON's doubled escapes for dots in a parent directory.
    const parent = '(subpath ' + JSON.stringify(area.parent) + ')'
    const depth = '/[^/]+'.repeat(area.parent.split(sep).filter(Boolean).length)
    rules.push(
      '(deny file-write* file-link (require-all ' +
        parent +
        ' (regex #"^' +
        depth +
        '/[^/]+/应用(/|$)")))',
      '(deny file-write-unlink (require-all ' + parent + ' (regex #"^' + depth + '(/[^/]+)?$")))',
      '(deny file-write* file-link (subpath ' + JSON.stringify(area.metadata) + '))',
    )
    for (let p = dirname(area.metadata); p !== dirname(p); p = dirname(p))
      rules.push('(deny file-write-unlink (literal ' + JSON.stringify(p) + '))')
  }
  return rules
}
export function guardAgentCommand(command: string, args: readonly string[]) {
  const source = protectedSource()
  if (!source) return { command, args: [...args] }
  if (process.platform !== 'darwin')
    throw Error('当前系统无法隔离空间源码，已阻止直接执行 Agent 命令')
  const rules = sourceDenyRules(source).join('\n')
  // Merge into Studio's existing credential sandbox. Nested Seatbelt launches fail.
  if (command === '/usr/bin/sandbox-exec' && args[0] === '-p') {
    return { command, args: ['-p', args[1] + '\n' + rules, ...args.slice(2)] }
  }
  return {
    command: '/usr/bin/sandbox-exec',
    args: ['-p', '(version 1)\n(allow default)\n' + rules, command, ...args],
  }
}
