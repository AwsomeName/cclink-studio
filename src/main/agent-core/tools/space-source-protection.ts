import { realpathSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { resolveProjectedSymlinkTarget } from '../../fs/projected-realpath'
import { targetPaths } from './owner-affair-write-guard'
import type { ToolExecutionContext } from './types'

export const spaceDenial =
  '普通 Agent 不能修改页面源码。请从该空间的「个性化设置」打开空间定制 Agent。'
let binding: (() => string | undefined) | undefined
let area: { parent: string; metadata: string } | undefined
export function bindSpaceSource(getRoot: () => string | undefined, custom?: typeof area) {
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
  const { parent, metadata } = area
  const child = withinSource(cwd, parent)
    ? resolve(cwd)
        .slice(parent.length + 1)
        .split(sep)[0]
    : undefined
  return [child ? join(parent, child, '应用') : parent, metadata]
}
export async function assertAgentTarget(path: string, moving = false) {
  const source = protectedSource()
  if (!source) return
  const check = (p: string) => {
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
  const roots = area ? [source, area.metadata] : [source]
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
  const rules = ['(deny file-write* file-link (subpath ' + JSON.stringify(path) + '))']
  for (let p = dirname(path); p !== dirname(p); p = dirname(p))
    rules.push('(deny file-write-unlink (literal ' + JSON.stringify(p) + '))')
  if (area) {
    const prefix = area.parent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    rules.push(
      '(deny file-write* file-link (regex #' +
        JSON.stringify('^' + prefix + '/[^/]+/应用(/|$)') +
        '))',
      '(deny file-write-unlink (regex #' + JSON.stringify('^' + prefix + '(/[^/]+)?$') + '))',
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
