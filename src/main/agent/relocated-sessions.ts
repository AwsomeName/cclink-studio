import { randomUUID } from 'node:crypto'
import { copyFile, link, lstat, mkdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import type { AgentBridge } from './agent-bridge'
import type { AgentRuntimeStateStore, TrustedAgentSessionRecord } from './agent-runtime-state-store'

const code = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code

async function missing(path: string): Promise<boolean> {
  return lstat(path).then(
    () => false,
    (error) => code(error) === 'ENOENT',
  )
}

/** A disconnected disk is not proof that the project was moved. */
async function movedAway(path: string): Promise<boolean> {
  if (!isAbsolute(path) || !(await missing(path))) return false
  const [, top, volume] = path.split(sep)
  return top !== 'Volumes' || !volume || !(await missing(join(sep, top, volume)))
}

/** Claude Code stores transcripts per working directory and cannot resume from another one. */
function transcript(profile: string, cwd: string, sessionId: string): string | null {
  const folder = cwd.normalize('NFC').replace(/[^a-zA-Z0-9]/g, '-')
  // Longer names carry a private hash suffix. Leave those to Claude's own error.
  if (folder.length > 200 || !/^[\w-]+$/.test(sessionId)) return null
  return join(profile, 'projects', folder, sessionId + '.jsonl')
}

/** Copies one conversation transcript, never credentials. The original stays in place. */
async function copyTranscript(
  record: TrustedAgentSessionRecord,
  to: string,
  claudeApiDir: string,
): Promise<void> {
  const profile =
    record.runtimeBindingKey === 'claude-local'
      ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
      : record.runtimeBindingKey === 'claude-code'
        ? claudeApiDir
        : null
  if (!profile || !record.workspaceKey) return
  const source = transcript(profile, record.workspaceKey, record.sessionId)
  const target = transcript(profile, to, record.sessionId)
  if (!source || !target || source === target || (await missing(source))) return
  await mkdir(join(target, '..'), { recursive: true, mode: 0o700 })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await copyFile(source, temporary)
    // Unlike rename, link never replaces a transcript that is already there.
    await link(temporary, target).catch((error) => {
      if (code(error) !== 'EEXIST') throw error
    })
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

/**
 * Follow a renamed or moved project. `ids` must come from conversation files already verified
 * against the project identity at `path`. Runs on every open, so conversations whose visible
 * history was migrated by an earlier version are repaired too.
 */
export async function relocateProjectSessions(
  state: AgentRuntimeStateStore,
  bridge: Pick<AgentBridge, 'sessionsRelocated'> | null,
  claudeApiDir: string,
  ids: readonly string[],
  path: string,
): Promise<string[]> {
  const stale = state.foreignWorkspaces(ids, path)
  if (!stale.size) return []
  const from = new Set<string>()
  for (const key of new Set([...stale.values()].flat())) if (await movedAway(key)) from.add(key)
  if (!from.size) return []
  const ready: string[] = []
  for (const id of stale.keys()) {
    const session = state.getSession(id)
    try {
      if (session?.workspaceKey && from.has(session.workspaceKey))
        await copyTranscript(session, path, claudeApiDir)
      ready.push(id)
    } catch (error) {
      // Keep the old binding, so the next open can retry.
      console.warn('[RelocatedSessions] 会话文件复制失败', code(error) ?? 'unknown')
    }
  }
  const { moved, saved } = state.relocate(ready, from, path)
  bridge?.sessionsRelocated(moved, path)
  await saved
  if (moved.length) console.info('[RelocatedSessions] 项目路径变化，已恢复会话归属', moved.length)
  return moved
}
