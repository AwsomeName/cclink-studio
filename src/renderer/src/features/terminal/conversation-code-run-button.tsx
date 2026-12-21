import { workspaceRefSourceLabel, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { createContext, useRef, useState } from 'react'
import { terminalCodeBlockSourceKey, type TerminalCodeBlockSource } from '@shared/terminal'
import { useCommandStore } from '../../stores/command-store'
import { useTerminalStore } from '../../stores/terminal-store'
import { useToastStore } from '../../components/common/Toast'
import { findCodeBlockSession, revealConversationTerminal } from './conversation-terminal-command'

interface RemoteCommandScope {
  ref: RemoteWorkspaceRef
  unavailable?: string
}
export const RemoteConversationTerminal = createContext<RemoteCommandScope | undefined>(undefined)

export interface ConversationCodeCommandContext {
  remote?: RemoteCommandScope

  conversationId: string
  messageId: string
  contentIndex: number
  workspaceKey: string
  isStreaming: boolean
}

export function ConversationCodeRunButton({
  context,
  line,
  inlineIndex,
}: {
  context: ConversationCodeCommandContext
  line: number
  inlineIndex?: number
}): React.ReactElement {
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const source: TerminalCodeBlockSource = {
    conversationId: context.conversationId,
    messageId: context.messageId,
    contentIndex: context.contentIndex,
    line,
    inlineIndex,
  }
  const key = terminalCodeBlockSourceKey(source, context.workspaceKey, context.remote?.ref)
  const session = useTerminalStore((state) =>
    findCodeBlockSession(source, context.workspaceKey, state.sessions, context.remote?.ref),
  )
  const waiting = useTerminalStore((state) =>
    state.pendingConfirmations.some((request) => request.terminalSessionId === session?.sessionId),
  )
  const label = waiting
    ? '等待确认'
    : pending
      ? '启动中…'
      : session && session.status !== 'idle'
        ? '查看终端'
        : '在终端运行'
  const run = async (): Promise<void> => {
    if (pendingRef.current) return
    if (session && session.status !== 'idle') {
      revealConversationTerminal(session)
      return
    }
    pendingRef.current = true
    setPending(true)
    try {
      const result = await useCommandStore
        .getState()
        .executeCommand('terminal.runConversationCodeBlock', {
          source: 'toolbar',
          target: {
            kind: 'message',
            workspaceKey: context.workspaceKey,
            conversationId: source.conversationId,
            messageId: source.messageId,
            remoteCommandWorkspace: context.remote?.ref,
            codeBlock: { contentIndex: source.contentIndex, line, inlineIndex },
          },
        })
      if (!result.ok) useToastStore.getState().show(result.message ?? '命令未启动', 'error')
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }
  const remote = context.remote
  const location = remote
    ? workspaceRefSourceLabel(remote.ref) +
      ' · ' +
      (remote.ref.endpointName ? '' : remote.ref.endpointId + ' · ') +
      remote.ref.path
    : '本机 · ' + context.workspaceKey
  if (remote?.unavailable && (!session || session.status === 'idle')) {
    return inlineIndex === undefined ? (
      <span className="conversation-command-unavailable" title={remote.unavailable}>
        {remote.unavailable}
      </span>
    ) : (
      <></>
    )
  }
  return (
    <button
      type="button"
      className="conversation-markdown-code-run"
      data-code-command={key}
      disabled={context.isStreaming || pending || waiting}
      title={context.isStreaming ? '消息生成完成后可运行' : `${label} · ${location}`}
      aria-label={`${label}${inlineIndex === undefined ? '代码块' : '行内命令'}`}
      onClick={() => void run()}
    >
      <span aria-hidden="true">▷</span>
      {inlineIndex === undefined || label !== '在终端运行' ? <span>{label}</span> : null}
    </button>
  )
}
