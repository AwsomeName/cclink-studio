import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { toMountedResource } from './payload'
import type { AgentResourceCandidate } from './view-model'

export async function mountTerminal(candidate: AgentResourceCandidate, conversationId: string) {
  const tabId = candidate.ref.tabId
  const current = () => useTabStore.getState().tabs.find((t) => t.id === tabId)?.terminal?.sessionId
  const sessionId = current()
  try {
    if (!sessionId || !tabId) throw Error('请等待终端启动后再挂载')
    const mount = await window.cclinkStudio.terminal.access({
      action: 'mount',
      label: candidate.label.slice(0, 128),
      tabId,
      sessionId,
      conversationId,
    })
    if (!mount || sessionId !== current()) {
      if (mount) await window.cclinkStudio.terminal.access({ action: 'revoke', mount })
      throw Error('终端已变化，请重新挂载')
    }
    return { ...toMountedResource(candidate), ref: { ...candidate.ref, terminalMount: mount } }
  } catch (error) {
    useToastStore.getState().show(error instanceof Error ? error.message : '终端挂载失败', 'error')
    return
  }
}
