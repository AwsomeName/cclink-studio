import { isLongtermPath, parseLongtermFile } from '@shared/work-task/longterm-task-file'
import type { ContextTarget } from '../context-actions/context-target'
import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import type { TaskPrefill } from './scheduled-task-draft-registry'
import { parseResourcePaths } from './scheduled-task-paths'
import { createScheduledTaskTab } from './scheduled-task-view-model'

type FileTarget = Extract<ContextTarget, { kind: 'file' }>
export const isTaskArchive = (target: FileTarget) =>
  target.fileType === 'file' && isLongtermPath(target.path)

async function readArchive(root: string, path: string) {
  const { content } = await window.cclinkStudio.fs.readFile(path)
  const parsed = parseLongtermFile(content)
  if (!parsed.ok)
    throw Error(
      '旧任务文件解析失败' +
        (parsed.error.line ? '（第 ' + parsed.error.line + ' 行）' : '') +
        '：' +
        parsed.error.message,
    )
  const { document } = parsed
  const id = document.properties.scheduled_task
  if (!id) return { document }
  const result = await window.cclinkStudio.scheduledTasks.inspect(root)
  if (!result.success) throw Error(result.error?.message || '无法读取本项目的定时任务')
  const task = result.tasks.find((item) => item.definition.id === id)
  if (!task && result.issues?.some((issue) => issue.taskId === id))
    throw Error('关联的定时任务定义异常，请先在定时任务中处理')
  return { document, task }
}

// Compare the path before adding the directory marker. A textarea normalizes CR to LF.
function canPrefillPath(path: string, root: string): boolean {
  try {
    const parsed = parseResourcePaths(path.replace(/\r\n?/g, '\n'), root)
    return parsed.length === 1 && parsed[0].path === path
  } catch {
    return false
  }
}

const report =
  '只读检查上述资源，不修改任何文件。输出简短的 Markdown 报告，首行必须是「结论：正常」或「结论：发现问题」，随后列出问题、依据及文件路径。'

export async function fileTaskTab(
  root: string,
  target: FileTarget,
  relative: string,
): Promise<{ tab: ReturnType<typeof createScheduledTaskTab>; task?: ScheduledTaskSnapshot }> {
  const archive = isTaskArchive(target) ? await readArchive(root, target.path) : null
  if (archive?.task) return { tab: createScheduledTaskTab(root, archive.task), task: archive.task }
  if (!archive && !canPrefillPath(relative, root))
    throw Error('暂不支持此资源路径，请检查首尾空白、换行或反斜杠并重命名')
  const props = archive?.document.properties
  const schedule = props?.schedule
  const resourcePaths = props
    ? await Promise.all(
        props.resources.map(async ({ path }) => {
          // The old schema stored paths only. Keep missing resources visible for manual correction.
          const entry = await window.cclinkStudio.fs
            .stat(root.replace(/\/$/, '') + '/' + path)
            .catch(() => null)
          return entry?.type === 'directory' && !path.endsWith('/') ? path + '/' : path
        }),
      )
    : [relative + (target.fileType === 'directory' ? '/' : '')]
  const prefill: TaskPrefill = {
    title: props?.title ?? '检查' + target.name,
    instruction: [
      '职责：' + (props?.duty ?? '检查 ' + relative + ' 是否存在问题'),
      '只读资源：' + resourcePaths.join('、'),
      ...(props?.rules.length ? ['规则：' + props.rules.join('；')] : []),
      ...(archive?.document.experience ? ['积累的经验：' + archive.document.experience] : []),
      report,
    ].join('\n'),
    resourcePaths: resourcePaths.join('\n'),
    scheduleKind: schedule?.kind ?? 'weekly',
    weekdays: schedule?.kind === 'weekly' ? schedule.weekdays : [1],
    time: schedule?.time ?? '09:00',
    timezone: schedule?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  }
  const tab = createScheduledTaskTab(root)
  tab.scheduledTask.prefill = prefill
  return { tab }
}
