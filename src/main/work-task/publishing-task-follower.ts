import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import type { WorkTaskService, WorkTaskSnapshot } from './work-task-service'
import type { WorkTaskAgentBinding } from './work-task-agent-binding'

/**
 * 文章发布短工作（W3, ADR 0035）: the publishing task (WebAffair) owns every publishing step; the
 * short work's status only follows the WebAffair's real execution facts. Nothing here is inferred
 * from timing or Agent text.
 */

export interface PublishingOutcome {
  status: 'running' | 'waiting'
  /** One line for the task's record. */
  reason: string
}

export const PUBLISH_HOLD_CODE = 'publish_not_authorized'

/** What the short work should show for a publishing task's current execution, or null. */
export function publishingOutcome(affair: WebAffair): PublishingOutcome | null {
  const publishing = affair.articlePublishing
  if (!publishing) return null
  const { execution } = publishing
  const step = publishing.checkpoints.find((item) => item.stepId === execution.currentStepId)
  const label = step?.label ?? execution.currentStepId ?? '准备'
  const failure =
    step?.error?.message ?? publishing.executionProtocol.current?.failure?.message ?? ''
  switch (execution.status) {
    case 'preparing':
    case 'running':
    case 'checking-runtime':
      return { status: 'running', reason: `发布执行中：${label}` }
    case 'waiting-human':
      if (
        execution.currentStepId === 'publish' &&
        (step?.error?.code === PUBLISH_HOLD_CODE || publishing.publishHold)
      )
        return {
          status: 'waiting',
          reason: `草稿已保存并核验${publishing.draft?.platformDraftId ? `（草稿 ${publishing.draft.platformDraftId}）` : ''}，等你决定：只保存草稿，或授权公开发布`,
        }
      return { status: 'waiting', reason: `需要你处理（${label}）：${failure || '见执行条'}` }
    case 'interrupted':
      return {
        status: 'waiting',
        reason: `发布执行中断（${label}）${failure ? '：' + failure : ''}`,
      }
    case 'failed':
      return {
        status: 'waiting',
        reason: `发布执行失败（${label}）${failure ? '：' + failure : ''}`,
      }
    case 'result-unknown':
      return { status: 'waiting', reason: '发布结果未知，只允许核验，不会重复提交' }
    case 'published':
      return {
        status: 'waiting',
        reason: `已公开发布${publishing.publication.url ? `：${publishing.publication.url}` : ''}，等你确认`,
      }
    default:
      return null
  }
}

/** Moves linked short works when their publishing task changes. */
export class PublishingTaskFollower {
  private stopped = false
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private readonly options: {
      service: WorkTaskService
      binding: WorkTaskAgentBinding
      getAffair: (affairId: string) => WebAffair | null
    },
  ) {}

  stop(): Promise<void> {
    this.stopped = true
    return this.queue
  }

  affairChanged(affairId: string): Promise<void> {
    if (this.stopped) return this.queue
    this.queue = this.queue
      .catch(() => undefined)
      .then(() => this.follow(affairId))
      .catch((error: unknown) => console.warn('[WorkTask] 跟随发布任务失败:', error))
    return this.queue
  }

  private owns(affairId: string, root: string) {
    const affair = this.options.getAffair(affairId)
    return (
      affair?.id === affairId &&
      !!affair.articlePublishing &&
      affair.workspaceRef?.kind === 'local' &&
      affair.workspaceRef.path === root
    )
  }

  async getAffair(snapshot: WorkTaskSnapshot, root: string) {
    const id = await this.options.binding.getAffair(snapshot)
    if (id && !this.owns(id, root)) throw Error('发布任务来源与当前工作空间不一致或暂不可用')
    return id
  }

  async bindAffair(snapshot: WorkTaskSnapshot, root: string, id: string) {
    if (snapshot.document?.properties.mode !== 'publishing' || !this.owns(id, root))
      throw Error('发布任务不属于此工作空间')
    await this.options.binding.bindAffair(snapshot, root, id)
  }

  /** Catch up from the owner after a restart or missed event. Never restart a publish. */
  async reconcile(snapshot: WorkTaskSnapshot, root: string): Promise<WorkTaskSnapshot> {
    const props = snapshot.document?.properties
    if (props?.mode !== 'publishing' || props.status === 'done' || props.status === 'dropped')
      return snapshot
    const id = await this.options.binding.getAffair(snapshot)
    if (!id) return snapshot
    await this.affairChanged(id)
    return this.options.service.read(snapshot.path, root)
  }

  private async follow(affairId: string): Promise<void> {
    const affair = this.options.getAffair(affairId)
    if (!affair || affair.id !== affairId || affair.workspaceRef?.kind !== 'local') return
    const outcome = publishingOutcome(affair)
    if (!outcome) return
    const { service, binding } = this.options
    for (const task of await binding.tasksForAffair(affairId)) {
      if (task.root !== affair.workspaceRef.path) continue
      const reason = outcome.reason.replace(/\s*\n\s*/g, ' ').trim()
      const changed = await binding.withRoot(task.root, async () => {
        const snapshot = await service.read(task.taskPath, task.root)
        const props = snapshot.document?.properties
        if (
          props?.id !== task.taskId ||
          props.mode !== 'publishing' ||
          (await binding.getAffair(snapshot)) !== affairId
        )
          return false
        const status = props.status
        if (status === 'done' || status === 'dropped') return false
        // Deduplicate against the actual file, including changes made by an older Studio.
        if (status === outcome.status && snapshot.document?.records.at(-1)?.text.endsWith(reason))
          return false
        if (outcome.status === 'running') {
          if (status === 'running')
            await service.appendRecord(task.taskPath, task.root, outcome.reason)
          else await service.transition(task.taskPath, task.root, 'running', outcome.reason)
        } else {
          // A task still in draft first enters 进行中: the run really started before it waited.
          if (status === 'draft')
            await service.transition(task.taskPath, task.root, 'running', '发布任务已开始')
          if (status === 'waiting')
            await service.appendRecord(task.taskPath, task.root, outcome.reason)
          else await service.transition(task.taskPath, task.root, 'waiting', outcome.reason)
        }
        return true
      })
      if (changed) binding.notifyChanged(task.root)
    }
  }
}
