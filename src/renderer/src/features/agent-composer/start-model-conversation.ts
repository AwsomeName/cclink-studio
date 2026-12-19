import { selectionOf, type ModelConnection, type Consumer } from '@shared/model-connections'
import { OPEN_CODE_BINDING } from '@shared/agent-runtime'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { captureActiveWorkspaceTarget } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { focusAgentComposer } from '../../features/markdown/markdown-navigation'
import { createConversationRuntimeForWorkspace } from '../../features/agent-conversations/view-model'
type Agent = Exclude<Consumer, 'search'>
export function startModelConversation(agent: Agent, item: ModelConnection, draft = '') {
  const { ref } = captureActiveWorkspaceTarget()
  if (ref.kind !== 'local') throw Error('请先打开本地项目，再新建会话')
  const selection = selectionOf(item, agent)
  const store = useAgentStore.getState()
  store.createConversation({
    input: draft,
    runtime: createConversationRuntimeForWorkspace(ref),
    runtimeBinding:
      agent === 'opencode'
        ? { ...OPEN_CODE_BINDING, selection }
        : { kind: 'claude-code', selection },
    activate: true,
  })

  useAppPageStore.getState().showWorkbench()
  useUIStore.getState().showAgentChat()
  requestAnimationFrame(focusAgentComposer)
}
