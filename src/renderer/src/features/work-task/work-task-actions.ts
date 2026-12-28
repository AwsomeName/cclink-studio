import { isProjectAffairPath } from '@shared/work-task/project-affair'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { WORK_TASK_SUFFIX, type WorkTaskMode } from '@shared/work-task/work-task-file'
import { LONGTERM_SUFFIX } from '@shared/work-task/longterm-task-file'
import { useAgentStore, useTabStore, useUIStore } from '../../stores'
import { belongsToProject } from '../agent-conversations/project-conversations'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'

export type WorkTaskDraftResource = { path: string; access: 'read' | 'write' }

export function workTaskTitleFromPath(path: string): string {
  const name = path.split('/').pop() ?? path
  for (const suffix of [WORK_TASK_SUFFIX, LONGTERM_SUFFIX])
    if (name.toLowerCase().endsWith(suffix)) return name.slice(0, -suffix.length)
  return name
}

/** Opens a work file as a Tab (one Tab per file). */
export function openWorkTaskTab(path: string, title?: string): void {
  useTabStore.getState().openTab({
    type: 'work-task',
    title: title ?? workTaskTitleFromPath(path),
    icon: isProjectAffairPath(path) ? '◈' : '◎',
    filePath: path,
  })
}

/** Opens the new-task form in the main area. Nothing is written until you press 开始 or 保存. */
export function openNewWorkTaskForm(
  resources: WorkTaskDraftResource[] = [],
  mode?: WorkTaskMode,
  options: { lockMode?: boolean; label?: string } = {},
): void {
  useTabStore.getState().openTab({
    type: 'work-task',
    title: options.label ? `新建${options.label}` : '新建工作',
    icon: '◎',
    workTaskDraft: {
      resources,
      ...(mode ? { mode } : {}),
      ...(mode && options.lockMode ? { lockMode: true } : {}),
    },
    forceNew: true,
  })
}

/** Opens the new 周期值守 form; resources are pre-filled as read-only. */
export function openNewLongtermForm(paths: string[] = []): void {
  useTabStore.getState().openTab({
    type: 'work-task',
    title: '新建周期值守',
    icon: '◷',
    workTaskDraft: { resources: paths.map((path) => ({ path, access: 'read' })), kind: 'longterm' },
    forceNew: true,
  })
}

/** Project-relative POSIX path of an absolute path inside the project, or null. */
export function projectRelativePath(root: string, path: string): string | null {
  const base = root.endsWith('/') ? root : root + '/'
  return path.startsWith(base) ? path.slice(base.length) : null
}

function revealConversation(conversationId: string): void {
  const agent = useAgentStore.getState()
  agent.switchConversation(conversationId)
  useUIStore.getState().setAgentContentMode('chat')
  useUIStore.getState().setAgentPanelMode('right', 'user')
}

/**
 * Shows the task's Agent conversation on the right. With `create`, a task without a session gets
 * a new one bound to it on this device (ADR 0035). Returns the conversation id or null.
 */
export async function showWorkTaskConversation(
  path: string,
  title: string,
  options: { create: boolean; current?: () => boolean; draft?: string },
): Promise<string | null> {
  const intent = captureWorkbenchIntent()
  const workspaceRef = intent.target.ref
  const current = () => intent.current() && (!options.current || options.current())
  if (!current() || workspaceRef.kind !== 'local' || !projectRelativePath(workspaceRef.path, path))
    return null
  const session = await window.cclinkStudio.workTask.getSession({ path })
  if (!current()) return null
  if (!session.success) throw new Error(session.error)
  const agent = useAgentStore.getState()
  if (session.data && agent.conversations[session.data]) {
    if (!belongsToProject(agent.conversations[session.data], workspaceRef))
      throw Error('会话归属与短工作不一致，请核对工作空间和资料来源')
    revealConversation(session.data)
    return session.data
  }
  if (!options.create) return null
  const binding = agent.conversations[agent.activeConversationId]?.runtimeBinding
  const id = agent.createConversation({
    runtime: createConversationRuntimeForWorkspace(workspaceRef),
    runtimeBinding: !binding || binding.kind === 'acp' ? { kind: 'codex' } : binding,
    activate: false,
  })
  useAgentStore
    .getState()
    .renameConversation(id, `${isProjectAffairPath(path) ? '交办' : '工作'} · ${title}`)
  const bound = await window.cclinkStudio.workTask.bindSession({ path, conversationId: id })
  if (!bound.success) throw new Error(bound.error)
  if (!current()) return null
  if (options.draft && useAgentStore.getState().conversations[id]?.input === '')
    useAgentStore.getState().setInput(options.draft, id)
  revealConversation(id)
  return id
}

/** Starts (or continues) the Agent on a task. Studio attaches the task context in main. */
export async function startWorkTaskRun(
  path: string,
  title: string,
  message: string,
): Promise<void> {
  const conversationId = await showWorkTaskConversation(path, title, { create: true })
  if (!conversationId) throw new Error('无法打开这件工作的会话')
  const result = await createConversationRunController({ conversationId }).send(message)
  if (result.status === 'failed') throw new Error(result.error)
  if (result.status !== 'accepted' && result.status !== 'queued')
    throw new Error('Agent 没有开始，请在右侧会话中查看原因')
}

export function newProjectAffair() {
  useUIStore.getState().showPanel('handoffs')
  useTabStore.getState().openTab({
    type: 'work-task',
    title: '新建交办',
    icon: '◈',
    workTaskDraft: { kind: 'affair', resources: [] },
    forceNew: true,
  })
}
