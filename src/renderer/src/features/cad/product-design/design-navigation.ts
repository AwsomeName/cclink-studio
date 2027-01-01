import { useTabStore } from '../../../stores/tab-store'
import { useBoundTab } from '../../agent-conversations/bound-tab-context'
import { openDirectory } from '../../agent-conversations/directory-capability'
import { showBoundChat } from '../../agent-conversations/project-conversations'
export function openDesign(root: string, path: string, goal?: string, title?: string) {
  const dir = path.replace(/\/design\.json$/, '')
  return openDirectory(root, dir, 'product-design', goal, title)
}
export function designConversation(path: string) {
  const bound = useBoundTab.getState()
  if (
    !bound?.current() ||
    bound.phase !== 'ready' ||
    !bound.conversationId?.startsWith('design-') ||
    useTabStore.getState().getActiveTab()?.filePath + '/design.json' !== path
  )
    throw Error('请先打开该零件的专属会话')
  showBoundChat()
  return bound.conversationId
}
export const designDocuments = {
  async read({ path }: { path: string }) {
    const r = await window.cclinkStudio.cad.designStep({ kind: 'readDesign', path })
    if (!r.success) throw Error(r.error)
    if (r.data.kind !== 'readDesign') throw Error('读取设计失败')
    return r.data
  },
  onChanged(fn: (root: string) => void) {
    return window.cclinkStudio.historyFiles.onChanged(fn)
  },
}
