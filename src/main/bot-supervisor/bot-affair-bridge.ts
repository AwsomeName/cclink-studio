import { join, relative } from 'node:path'
import type { BotStep } from '../../shared/bot-supervisor/bot-supervisor-types'
import type { WorkTaskService } from '../work-task/work-task-service'
import type { ProjectAffairHarness } from '../work-task/project-affair-harness'
import type { WorkTaskAgentBinding } from '../work-task/work-task-agent-binding'
import type { Evidence } from './bot-decision-runner'

// Only the shared harness owns jobs, approvals and execution state.
export class BotAffairBridge {
  private listeners = new Set<(root: string) => void>()
  constructor(
    private readonly workTaskService: WorkTaskService,
    private harness: ProjectAffairHarness,
    private binding: Pick<WorkTaskAgentBinding, 'withRoot'>,
  ) {}
  changed(root: string) {
    for (const listener of this.listeners) listener(root)
  }
  async dispatch(
    root: string,
    step: BotStep,
    instruction: string,
    bind: (target: string) => void,
    signal: AbortSignal,
  ): Promise<Evidence> {
    return this.binding.withRoot(root, async () => {
      signal.throwIfAborted()
      if (step.mode !== 'research' && step.mode !== 'code')
        throw Error('请确认交办为调研或代码修改')
      const target = step.target
      const existing = /^交办\/[^/\\]+(?:\/事务\.md)?$/.test(target)
      if (
        !existing &&
        step.mode === 'code' &&
        (!target.startsWith('paths:') || !target.slice(6).trim())
      )
        throw Error('请在账本确认代码范围 paths: 或指定已有交办')
      const path = existing
        ? join(root, target, target.endsWith('/事务.md') ? '' : '事务.md')
        : (
            await this.workTaskService.affairs.create(root, {
              root,
              title: step.description.slice(0, 60),
              goal: instruction,
              acceptance: step.description,
              codePaths: step.mode === 'code' ? target.slice(6).split(',').join('\n') : undefined,
            })
          ).path
      signal.throwIfAborted()
      const task = await this.harness.read(root, path)
      const state = task.execution
      if (task.readOnlyReason) throw Error(task.readOnlyReason)
      if (!state || !!state.code !== (step.mode === 'code')) throw Error('关联交办类型不匹配')
      signal.throwIfAborted()
      bind(relative(root, path).replaceAll('\\', '/'))
      if (state.blocked) return { ok: false, summary: state.blocked }
      if (state.status === 'done') return { ok: true, summary: state.report ?? state.message }
      if (!['running', 'stopping', 'approval'].includes(state.status)) {
        await this.harness.command(root, {
          id: task.id,
          path,
          revision: state.revision,
          action: 'auto',
        })
      }
      signal.throwIfAborted()
      return new Promise<Evidence>((resolve, reject) => {
        const finish = () => {
          this.listeners.delete(change)
          signal.removeEventListener('abort', abort)
        }
        const abort = () => {
          finish()
          reject(Error('已停止督导'))
        }
        const change = (project: string) => {
          if (root !== project) return
          void this.binding
            .withRoot(root, () => this.harness.read(root, path))
            .then((view) => {
              if (signal.aborted) return
              const next = view.execution
              if (view.id !== task.id || !next) throw Error('交办身份变化')
              if (['running', 'stopping', 'approval'].includes(next.status)) return
              finish()
              resolve({
                ok: next.status === 'done',
                summary: next.blocked ?? next.report ?? next.message,
              })
            })
            .catch((error) => {
              finish()
              reject(error)
            })
        }
        signal.addEventListener('abort', abort, { once: true })
        this.listeners.add(change)
        change(root)
      })
    })
  }
}
