import { homedir } from 'node:os'
import { join } from 'node:path'
import { CodexAppServer } from '../agent-core/backends/codex-app-server'
import { getDefaultClaudeTransport } from '../agent-core/runtime/claude-transport'
import type { ClaudeTransport } from '../agent-core/runtime/claude-transport-types'
import type { TrustedAgentSessionRecord } from './agent-runtime-state-store'

export interface BranchPoint {
  runId: string
  nativeId: string
}

interface Fork {
  sessionId: string
  points: BranchPoint[]
}

interface Thread {
  id: string
  cwd: string
  turns: { id: string; status: string }[]
}

async function forkCodex(sessionId: string, cwd: string, points: BranchPoint[]): Promise<Fork> {
  const server = new CodexAppServer(
    () => {},
    () => {},
  )
  try {
    await server.start(cwd)
    const { thread: source } = await server.request<{ thread: Thread }>('thread/read', {
      threadId: sessionId,
      includeTurns: true,
    })
    const lastTurnId = points.at(-1)!.nativeId
    const end = source.turns.findIndex((t) => t.id === lastTurnId)
    if (
      source.id !== sessionId ||
      source.cwd !== cwd ||
      end < 0 ||
      source.turns[end].status !== 'completed'
    )
      throw Error('无法定位 Codex 轮次')
    const { config } = await server.request<{ config: { mcp_servers?: Record<string, unknown> } }>(
      'config/read',
      { cwd, includeLayers: false },
    )
    // No model turn, inherited tools or automatic goal execution during a fork.
    const disabled = Object.fromEntries(
      Object.keys(config.mcp_servers ?? {}).map((key) => [
        key,
        { enabled: false, required: false },
      ]),
    )
    const { thread } = await server.request<{ thread: Thread }>('thread/fork', {
      threadId: sessionId,
      lastTurnId,
      cwd,
      modelProvider: 'openai',
      deferGoalContinuation: true,
      sandbox: 'read-only',
      approvalPolicy: 'untrusted',
      runtimeWorkspaceRoots: [cwd],
      config: { mcp_servers: disabled },
    })
    // Older servers may ignore lastTurnId. Never bind an unverified full copy.
    if (
      !thread.id ||
      thread.id === sessionId ||
      thread.cwd !== cwd ||
      thread.turns.length !== end + 1 ||
      thread.turns.some(
        (t, i) => t.id !== source.turns[i].id || t.status !== source.turns[i].status,
      )
    )
      throw Error('Codex 分支边界核验失败')
    return { sessionId: thread.id, points }
  } finally {
    await server.stop()
  }
}

// Each Claude fork runs in an isolated worker with explicit CLAUDE_CONFIG_DIR (ADR 0093).
async function forkClaude(
  sessionId: string,
  dir: string,
  points: BranchPoint[],
  profile: string,
  transport: ClaudeTransport,
): Promise<Fork> {
  return transport.forkSession({
    sessionId,
    dir,
    points,
    configDir: profile,
  })
}

export async function forkNativeConversation(
  source: TrustedAgentSessionRecord,
  runId: string,
  profile: string,
  cwd: string,
  transport: ClaudeTransport = getDefaultClaudeTransport(),
): Promise<Fork> {
  const all = source.branchPoints ?? []
  const end = all.findIndex((point) => point.runId === runId)
  if (!source.workspaceKey || !cwd || source.boardDesign || end < 0)
    throw Error('这条回复没有可核验的分支位置')
  const points = all.slice(0, end + 1)
  switch (source.runtimeBindingKey) {
    case 'codex':
      return forkCodex(source.sessionId, cwd, points)
    case 'claude-local':
      return forkClaude(
        source.sessionId,
        cwd,
        points,
        process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
        transport,
      )
    case 'claude-code':
      if (profile) return forkClaude(source.sessionId, cwd, points, profile, transport)
  }
  throw Error('当前运行时不支持精确分支')
}
