import { isAbsolute, relative, resolve } from 'node:path'
import { editorBatchPaths } from './editor-batch-paths'
import type { ToolExecutionContext } from './types.js'

/**
 * "先提示暂停" (ADR 0039, Owner slice 1): when an ordinary conversation tries to change a file
 * inside an affair whose Owner is advancing it, the user is asked to pause that Owner first, so
 * the two cannot overwrite each other. The affair's own Owner sessions are not affected.
 *
 * Only path-addressed file tools are recognised; shell commands are not parsed here. This is a
 * guard against accidental overlap, not a security boundary.
 */
export interface EngagedOwnerAffair {
  id: string
  title: string
  ownerName: string
  /** Absolute affair folder. */
  path: string
}
export interface OwnerAffairWriteHost {
  authority?(
    context: ToolExecutionContext,
  ): Promise<import('./owner-tool-policy').OwnerToolAuthority>
  audit?(authority: import('./owner-tool-policy').OwnerToolAuthority, text: string): Promise<void>
  engaged(): Promise<EngagedOwnerAffair[]>
  /** Pauses the affair's Owner and records who is about to change which files (ADR 0038 §6). */
  pause(affairId: string, change: { conversationId: string; paths: string[] }): Promise<void>
}

const PATH_KEYS = ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path']
const NATIVE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const EDITOR_WRITE_TOOLS = new Set([
  'editor_mkdir',
  'editor_move',
  'editor_write',
  'editor_append',
  'editor_insert',
  'editor_save',
])
const CODEX_FILE_CHANGE = 'Codex 文件修改'
const CACHE_MS = 3000

let host: OwnerAffairWriteHost | null = null
let cache: { at: number; items: Promise<EngagedOwnerAffair[]> } | null = null

export function setOwnerAffairWriteHost(next: OwnerAffairWriteHost | null): void {
  host = next
  cache = null
}

export function ownerWriteHost() {
  return host
}

const bare = (toolName: string) => toolName.replace(/^mcp__cclink_studio__/, '')

export function targetPaths(toolName: string, params: Record<string, unknown>): string[] {
  const name = bare(toolName)
  if (name === CODEX_FILE_CHANGE) {
    const changes = Array.isArray(params.changes) ? params.changes : []
    return changes.flatMap((change) => {
      if (!change || typeof change !== 'object') return []
      const { path, kind } = change as { path?: unknown; kind?: unknown }
      const move =
        kind && typeof kind === 'object' ? (kind as { move_path?: unknown }).move_path : null
      const destination =
        kind && typeof kind === 'object' ? (kind as { movePath?: unknown }).movePath : undefined
      return [path, move, destination].filter((p): p is string => typeof p === 'string')
    })
  }
  if (!NATIVE_WRITE_TOOLS.has(name) && !EDITOR_WRITE_TOOLS.has(name)) return []
  if (name === 'editor_mkdir' || name === 'editor_move') return editorBatchPaths(name, params)
  return PATH_KEYS.map((key) => params[key]).filter((p): p is string => typeof p === 'string')
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel))
}

/** The engaged affair this write would touch, unless the writer is that affair's own session. */
export async function ownerAffairConflicts(
  context: ToolExecutionContext,
  toolName: string,
  params: Record<string, unknown>,
): Promise<Array<EngagedOwnerAffair & { paths: string[] }>> {
  if (!host) return []
  const paths = targetPaths(toolName, params)
  if (!paths.length) return []
  const base =
    context.trustedWorkspace?.kind === 'local' ? context.trustedWorkspace.rootPath : undefined
  const absolute = paths.map((p) => (isAbsolute(p) ? p : base ? resolve(base, p) : null))
  const now = Date.now()
  if (!cache || now - cache.at > CACHE_MS)
    cache = { at: now, items: host.engaged().catch(() => []) }
  const affairs = await cache.items
  const conversation = context.conversationId ?? ''
  return affairs.flatMap((affair) => {
    if (conversation.startsWith('owner-' + affair.id + '-')) return []
    const hit = absolute.filter(
      (p): p is string =>
        !!p &&
        (inside(affair.path, p) || (bare(toolName) === 'editor_move' && inside(p, affair.path))),
    )
    return hit.length ? [{ ...affair, paths: hit.map((p) => relative(affair.path, p) || '.') }] : []
  })
}

export async function pauseOwnerAffair(
  affairId: string,
  change: { conversationId: string; paths: string[] },
): Promise<void> {
  cache = null
  await host?.pause(affairId, change)
}
