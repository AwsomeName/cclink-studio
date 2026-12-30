import { composerHandleOf } from '../agent-composer/composer-handle'
import { plainMessage } from '@shared/message-parts'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { isOwnerConversationId } from '@shared/legacy-owner'
import {
  activeProjectSource,
  selectedProjectConversation,
  startProjectConversation,
  revealProjectChat,
} from '../agent-conversations/project-conversations'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { AGENT_FOCUS_COMPOSER_EVENT } from '../markdown/markdown-navigation'

/** Edit requests ask the AI to confirm multi-file, delete or rename changes first (§8A). */
export const editRule =
  '（如需修改多个文件、删除或重命名，请先列出将修改的文件清单，等我确认后再改；改完说明改了什么。）'

/** Opens the conversation with a prefilled request; the user finishes and sends it. */
export function askAi(text: string, target = captureActiveWorkspaceTarget()): void {
  if (!isWorkspaceTargetCurrent(target)) throw Error('工作区已切换，未填写会话')
  const { ref } = target
  const source = activeProjectSource(ref)
  if (ref.kind === 'remote') {
    useToastStore.getState().show('请先打开可用的本地会话', 'error')
    return
  }
  const store = useAgentStore.getState()
  const current = selectedProjectConversation(store, ref, source)
  // Never edit a background conversation or replace an existing draft or attachments.
  const reuse =
    current &&
    !isOwnerConversationId(current.id) &&
    !current.input &&
    !current.loading &&
    !current.pendingImages?.length &&
    !current.mountedResources.length
  const draft = plainMessage(text)
  const id = reuse ? current.id : startProjectConversation(ref, undefined, draft)
  if (reuse) {
    store.setInput(draft, id)
    revealProjectChat(source)
  }
  useUIStore.getState().setAgentPanelMode('right', 'user')
  const intent = captureWorkbenchIntent(ref)
  window.setTimeout(() => {
    if (!intent.current()) return
    if (
      selectedProjectConversation(
        useAgentStore.getState(),
        useWorkspaceStore.getState().activeWorkspaceRef,
        source,
      )?.id !== id
    )
      return
    window.dispatchEvent(new Event(AGENT_FOCUS_COMPOSER_EVENT))
    // Continue typing after the prefilled file reference.
    const input = document.activeElement
    composerHandleOf(input)?.setSelectionRange(text.length, text.length)
  }, 50)
}
