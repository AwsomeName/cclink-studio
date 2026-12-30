import { plainMessage } from '@shared/message-parts'
import { selectionOf, type ModelConnection, type Consumer } from '@shared/model-connections'
import { OPEN_CODE_BINDING } from '@shared/agent-runtime'
import { captureActiveWorkspaceTarget } from '../../stores/workspace-store'
import { scheduleAgentComposerFocus } from '../../features/markdown/markdown-navigation'
import { startProjectConversation } from '../agent-conversations/project-conversations'
type Agent = Exclude<Consumer, 'search'>
export function startModelConversation(agent: Agent, item: ModelConnection, draft = '') {
  const { ref } = captureActiveWorkspaceTarget()
  if (ref.kind !== 'local') throw Error('请先打开本地项目，再新建会话')
  const selection = selectionOf(item, agent)
  startProjectConversation(
    ref,
    agent === 'opencode' ? { ...OPEN_CODE_BINDING, selection } : { kind: 'claude-code', selection },
    plainMessage(draft),
  )
  scheduleAgentComposerFocus()
}
