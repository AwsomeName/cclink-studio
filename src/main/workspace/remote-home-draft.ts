import { setTimeout as delay } from 'node:timers/promises'
import { resolveRemoteWorkspaceFilePath } from '../../shared/remote-file-path'
import type { RemoteProvider } from '../../shared/remote-protocol'
import { workspaceRefLabel, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CodexHostSessionService } from '../codexhost/codexhost-session-service'
import { homeDraft, homePrompt } from './studio-home'
import { stripUrlCredentials } from './workspace-brief-ai'
import { safeEvidence, type Evidence } from './workspace-memory-evidence'

type Sessions = Pick<CodexHostSessionService, 'startReview' | 'readSession' | 'interrupt'>

// The review thread is projectless and read-only. Never hand a normal agent a
// writable workspace just to collect a draft, or stop a different turn on cancel.
async function review(
  sessions: Sessions,
  ref: RemoteWorkspaceRef,
  text: string,
  signal: AbortSignal,
) {
  const { sessionId, turnId } = await sessions.startReview(
    { machineId: ref.endpointId, text },
    signal,
  )
  if (!turnId) throw Error('远程起草请求未确认，请先核对远端会话')
  let stop: Parameters<Sessions['interrupt']>[0] | undefined
  try {
    for (;;) {
      const view = await sessions.readSession(sessionId, false)
      if (
        view.removed ||
        view.session.machineId !== ref.endpointId ||
        view.session.id !== sessionId
      )
        throw Error('远程起草会话已变化')
      const cwd = view.session.workspacePath
      stop =
        view.activeTurnId === turnId && view.epoch
          ? {
              ref: { ...ref, workspaceId: cwd, path: cwd },
              sessionId,
              turnId,
              epoch: view.epoch,
            }
          : undefined
      signal.throwIfAborted()
      const turn = view.turns.find((t) => t.id === turnId)
      if (turn?.state === 'completed') {
        const reply = turn.items.filter((item) => item.kind === 'assistant').at(-1)
        if (reply?.kind === 'assistant' && !turn.summaryOnly) return reply.text
        throw Error('远程模型未返回完整草稿')
      }
      if (
        view.interactions.length ||
        (turn && turn.state !== 'running') ||
        (view.activeTurnId && view.activeTurnId !== turnId)
      )
        throw Error('远程起草未完成，请重试或用模板创建')
      await delay(1500, undefined, { signal })
    }
  } finally {
    if (stop && signal.aborted) await sessions.interrupt(stop).catch(() => {})
  }
}

export async function draftRemoteHome(
  ref: RemoteWorkspaceRef,
  signal: AbortSignal,
  provider: Pick<RemoteProvider, 'listFileTree' | 'readFile'> | null | undefined,
  sessions: Sessions | null | undefined,
  generate: (prompt: string) => Promise<string>,
) {
  const path = resolveRemoteWorkspaceFilePath(ref, 'README.md')
  if (!provider || !path) throw Error('远程文件服务暂不可用')
  signal.throwIfAborted()
  const root = await provider.listFileTree({ ref, path: ref.path, depth: 1 })
  signal.throwIfAborted()
  if (!root.success || !root.tree) throw Error('未能读取远程项目目录')
  const rows: Evidence = []
  const entries = root.tree.children ?? []
  const names = entries
    .map((entry) => entry.name)
    .filter(
      (name) =>
        /^[\p{L}\d_-][\p{L}\d_. -]{0,79}$/u.test(name) &&
        !/secret|credential|password|token|private|\.pem$|\.key$|\.env|密钥|密码|凭证|^node_modules$/i.test(
          name,
        ),
    )
    .slice(0, 36)
  if (names.length) rows.push(['根目录', safeEvidence(names.join('、'))])
  if (entries.some((entry) => entry.name === 'README.md' && entry.type === 'file')) {
    const result = await provider.readFile({ ref, path })
    signal.throwIfAborted()
    if (result.success && result.file?.complete && result.file.path === path) {
      const { content } = result.file
      const excerpt = safeEvidence(
        stripUrlCredentials(content.slice(0, 12000), content.length > 12000),
      ).slice(0, 3500)
      if (excerpt) rows.push(['README.md', excerpt])
    }
  }
  if (!rows.length) throw Error('没有可供起草的远程资料')
  const prompt = homePrompt(rows)
  if (prompt.length > 16000) throw Error('项目摘要过长，请用模板创建')
  let text: string
  if (ref.transport === 'codexhost') {
    if (!sessions) throw Error('远程会话尚未就绪')
    text = await review(sessions, ref, prompt, signal)
  } else text = await generate(prompt)
  signal.throwIfAborted()
  return homeDraft(workspaceRefLabel(ref), rows, text)
}
