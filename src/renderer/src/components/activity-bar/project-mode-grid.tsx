import type { ComponentType } from 'react'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import {
  type WorkModeEntry,
  WORK_MODE_ENTRIES,
  countWorkByMode,
} from '../../features/work-task/work-modes'
import { openWorkTaskTab } from '../../features/work-task/work-task-actions'
import { useReviewPanels, revealReview } from '../../features/work-task/custom/mode-library'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import type { ActivityPanel } from '../../types'
import { IconList } from '../common/Icons'
import {
  openCapability,
  useCapabilities,
} from '../../features/custom-capability/custom-capability-store'
import type { Capability } from './capability-grid'

export function useWorkCapabilities(
  root: string | undefined,
  jobs: WorkTaskListItemDto[],
  icons: Record<WorkModeEntry['mode'], ComponentType<{ size?: number }>>,
  openPanel: (id: ActivityPanel, destination?: 'existing-work') => void,
  workspaceType: string,
  standardGeneral: boolean,
): Capability[] {
  const active = useUIStore((s) => s.activePanel)
  const current = useReviewPanels((s) => s.recipeId)
  const catalogRoot = useCapabilities((s) => s.root)
  const items = useCapabilities((s) => s.items)
  const sessions = useCapabilities((s) => s.sessions)
  const selected = useCapabilities((s) => s.selected)
  const confirmations = useAgentStore((s) => s.pendingConfirmations)
  if (!root) return []
  const counts = countWorkByMode(jobs)
  const result: Capability[] = WORK_MODE_ENTRIES.map(({ panel, mode, label, hint }) => {
    const count = counts[mode]
    return {
      id: panel,
      label,
      hint: hint + (count.open ? ' · ' + count.open + ' 件未完成' : ''),
      Icon: icons[mode],
      panel: true,
      active: active === panel,
      legacy: mode !== 'board-check',
      recommended:
        (mode === 'ai-video' && !standardGeneral) ||
        mode === 'writing' ||
        (workspaceType === 'electronics' && (mode === 'part-edit' || mode === 'board-check')),
      unfinished: count.open,
      waiting: count.waiting,
      open: () => openPanel(panel),
    }
  })
  const byMode = new Map(result.map((e) => [e.id, e]))
  if (catalogRoot === root)
    for (const item of items) {
      const pending = (['work', 'design'] as const).flatMap((mode) => {
        const conversation = sessions[item.id]?.[mode]
        return conversation && confirmations.some((c) => c.conversationId === conversation)
          ? [
              {
                path: conversation,
                title: mode === 'work' ? '工作模式' : '定制模式',
                open: () => openCapability(root, item, false, mode),
              },
            ]
          : []
      })
      result.push({
        pending,
        waiting: pending.length,
        id: item.identity,
        label: item.name,
        recommended: false,
        hint: item.reason || item.description || item.name,
        Icon: IconList,
        active: active === 'custom-capability' && selected === item.id,
        open: () => openCapability(root, item),
      })
    }
  // A .work.md file can arrive without the local recipe. Keep it reachable without inventing a template.
  for (const job of jobs) {
    const custom = job.customMode
    const id = custom
      ? 'custom:' + custom.id
      : WORK_MODE_ENTRIES.find((m) => m.mode === (job.mode ?? 'writing'))?.panel
    if (!id) continue
    const show = () => {
      if (custom) revealReview()
      else openPanel(id as ActivityPanel, 'existing-work')
      openWorkTaskTab(job.path, job.title)
    }
    if (custom && !byMode.has(id)) {
      const entry: Capability = {
        id,
        label: custom.name,
        Icon: IconList,
        hint: '本机缺少模板，打开已有任务',
        recommended: false,
        legacy: false,
        active: active === 'custom-work' && current === custom.id,
        waiting: counts[`custom:${custom.id}`]?.waiting,
        open: show,
      }
      byMode.set(id, entry)
      result.push(entry)
    }
    const entry = byMode.get(id)
    if (entry && job.status === 'waiting') {
      entry.pending ??= []
      entry.pending.push({ path: job.path, title: job.title, open: show })
    }
  }
  return result
}
