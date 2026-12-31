import { parseMessageParts, type InlineReference } from '@shared/message-parts'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import type { AgentMountedResource } from '../../types'
import { mountTerminal } from '../agent-conversations/mount-terminal'
import { useToastStore } from '../../components/common/Toast'

const chosen = new Map<string, { scope: string; session: string; identity: string }>()
const identity = (r: InlineReference) => JSON.stringify([r.id, r.kind, r.ref, r.label, r.detail])
function sessionOf(r: InlineReference) {
  const tab = useTabStore.getState().tabs.find((t) => t.id === r.ref.tabId)
  const terminal = tab?.terminal
  return terminal && workspaceRefKey(terminal.runtime.workspaceRef) === r.ref.workspaceKey
    ? terminal.sessionId
    : undefined
}
export function rememberTerminalChoice(item: InlineReference, scope: string) {
  const session = sessionOf(item)
  if (session) chosen.set(item.id, { scope, session, identity: identity(item) })
}
export function rememberInsertedTerminal(result: { value: string; id: string }, scope: string) {
  const reference = parseMessageParts(result.value).refs.find((r) => r.id === result.id)
  if (reference) rememberTerminalChoice(reference, scope)
}
export function terminalChoiceError(item: InlineReference, scope?: string) {
  const choice = chosen.get(item.id)
  if (
    !choice ||
    choice.identity !== identity(item) ||
    (scope !== undefined && choice.scope !== scope)
  )
    return '终端引用需重新选择'
  if (sessionOf(item) !== choice.session) return '终端已关闭或发生变化，请重新选择'
}

export async function inlineTerminalGrants(
  value: string,
  scope: string,
  conversationId: string,
  mounted: AgentMountedResource[],
  current: () => boolean,
) {
  const refs = parseMessageParts(value).refs.filter(
    (r) => r.kind === 'terminal' && r.ref.selectedText === undefined,
  )
  const temporary = new Set<string>()
  const grants = new Map<string, string>()
  let unsubscribe: (() => void) | undefined
  const release = async () => {
    unsubscribe?.()
    unsubscribe = undefined
    const keys = [...temporary]
    temporary.clear()
    await Promise.all(
      keys.map((mount) =>
        window.cclinkStudio.terminal
          .access({ action: 'revoke', mount })
          .catch(() => useToastStore.getState().show('终端撤销未确认', 'warning')),
      ),
    )
  }
  try {
    for (const item of refs) {
      const error = terminalChoiceError(item, scope)
      if (error || !current()) throw Error(error ?? '当前会话已切换')
      let grant = mounted.find(
        (r) => r.kind === 'terminal' && r.ref.tabId === item.ref.tabId && r.ref.terminalMount,
      )?.ref.terminalMount
      if (!grant) {
        const entry = await mountTerminal(
          { ...item, source: 'open-tab', searchText: item.label },
          conversationId,
        )
        grant = entry?.ref.terminalMount
        if (!grant) throw Error('终端授权失败，请重新选择')
        temporary.add(grant)
      }
      grants.set(item.id, grant)
    }
    if (refs.length && (!current() || refs.some((item) => terminalChoiceError(item, scope))))
      throw Error('当前会话或终端已变化，请重新选择')
    return {
      grants,
      release,
      watch: (subscribe: (check: () => void) => () => void, alive = current) => {
        if (!temporary.size) return
        const check = () => {
          if (!alive()) {
            void release()
          }
        }
        unsubscribe = subscribe(check)
        check()
      },
    }
  } catch (e) {
    await release()
    throw e
  }
}
