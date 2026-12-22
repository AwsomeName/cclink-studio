import { workspaceRefLabel } from '@shared/workspace-ref'
import { viewUpdateTask, type UpdateTask } from '../../features/update/update-tasks'
import { useToastStore } from '../common/Toast'

const kinds = { chat: 'Agent 会话', scheduled: '定时任务', bot: 'Bot', other: '后台任务' }

export function UpdateTaskList({
  tasks,
  busy,
  close,
  otherWork,
}: {
  tasks: UpdateTask[]
  busy: boolean
  close: () => void
  otherWork: boolean
}) {
  const failed = tasks.filter((t) => t.state === '未确认停止').length
  const stopped = tasks.filter((t) => t.state === '已停止' || t.state === '已结束').length
  const stopping = busy && tasks.some((t) => t.state === '正在停止')
  const view = async (task: UpdateTask) => {
    try {
      await viewUpdateTask(task)
      close()
    } catch (error) {
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : '未能打开任务', 'error')
    }
  }
  return (
    <div className="update-tasks">
      <strong>
        {failed
          ? `还有 ${failed} 项未确认停止`
          : stopped === tasks.length
            ? '任务已结束'
            : stopping
              ? '正在停止任务'
              : busy
                ? '正在核实任务状态'
                : otherWork
                  ? '请先处理其他事项'
                  : `还有 ${tasks.length} 项任务正在运行`}
      </strong>
      <p>
        {failed || otherWork || tasks.some((t) => t.reason)
          ? '当前版本不会退出。处理后请重新检查。'
          : stopping
            ? `已确认结束 ${stopped} / ${tasks.length} 项。全部结束后才会重启。`
            : stopped === tasks.length
              ? '正在复查工作现场。'
              : '停止下列任务后，Studio 将保存工作现场并自动安装更新。'}
      </p>
      <ul>
        {tasks.map((t) => {
          const { run } = t
          const project = run.workspaceKey
            ? workspaceRefLabel({ kind: 'local', path: run.workspaceKey })
            : '未归档'
          const start = new Date(run.startedAt).toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })
          return (
            <li key={JSON.stringify([run.conversationId, run.runId])}>
              <div>
                <strong>{t.title}</strong>
                <span title={run.workspaceKey ?? project}>
                  {project}　·　{kinds[run.source]}　·　{start} 开始
                </span>
                {t.reason && <span>{t.reason}</span>}
              </div>
              <span className="update-task-state" data-state={t.state}>
                {t.state}
              </span>
              {(t.createdAt != null || t.task) && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={'查看' + t.title}
                  onClick={() => void view(t)}
                >
                  查看
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <p>会话记录保留，定时计划照常执行。已写入的文件不会回退。</p>
    </div>
  )
}
