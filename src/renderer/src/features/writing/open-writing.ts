import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { showBoundChat } from '../agent-conversations/project-conversations'
import { openLocalFile } from '../local-browse/open-local-path'
import { rememberManuscript, isManuscript } from './documents'
import { useToastStore } from '../../components/common/Toast'

export async function openWriting(
  root: string,
  path: string,
  options: { goal?: string; replace?: string } = {},
) {
  const target = captureActiveWorkspaceTarget()
  if (target.ref.kind !== 'local' || target.ref.path !== root || !isManuscript(path))
    throw Error('请在原项目中选择 Markdown 文稿')
  const current = () => isWorkspaceTargetCurrent(target)
  const tabId = await openLocalFile(path, { workspaceOnly: true, current })
  const tab = useTabStore.getState().getActiveTab()
  if (!current() || !tabId || tab?.id !== tabId || tab.type !== 'editor' || tab.filePath !== path)
    throw Error('未能打开文稿，请核对文件位置')
  const row = await rememberManuscript(root, path, options.replace)
  if (!current() || useTabStore.getState().getActiveTab()?.id !== tabId) return
  useTabStore.setState((s) => ({
    tabs: s.tabs.map((t) =>
      t.id === tabId
        ? {
            ...t,
            manuscriptId: row.id,
            manuscriptRequest: crypto.randomUUID(),
            manuscriptGoal: options.goal,
          }
        : t.manuscriptId === row.id
          ? { ...t, manuscriptId: undefined }
          : t,
    ),
  }))
  useUIStore.getState().showPanel('writing')
  showBoundChat()
}
export function writingError(error: unknown) {
  useToastStore.getState().show(error instanceof Error ? error.message : String(error), 'error')
}
