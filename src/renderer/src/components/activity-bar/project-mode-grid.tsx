import type { ComponentType } from 'react'
import type { WorkTaskMode } from '@shared/work-task/work-task-file'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import { WORK_MODE_ENTRIES, countWorkByMode } from '../../features/work-task/work-modes'
import { openWorkTaskTab } from '../../features/work-task/work-task-actions'
import {
  resume,
  useLibrary,
  useReviewPanels,
  revealReview,
} from '../../features/work-task/custom/mode-library'
import { useUIStore } from '../../stores/ui-store'
import type { ActivityPanel } from '../../types'
import { IconList } from '../common/Icons'
import type { Capability } from './capability-grid'

export function useWorkCapabilities(
  root: string | undefined,
  jobs: WorkTaskListItemDto[],
  icons: Record<WorkTaskMode, ComponentType<{ size?: number }>>,
  openPanel: (id: ActivityPanel, fromMenu: boolean) => void,
  workspaceType: string,
): Capability[] {
  const active = useUIStore((s) => s.activePanel)
  const current = useReviewPanels((s) => s.recipeId)
  const recipes = useLibrary(root ?? null)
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
        mode === 'ai-video' ||
        mode === 'writing' ||
        (workspaceType === 'electronics' && (mode === 'part-edit' || mode === 'board-check')) ||
        (workspaceType === 'company' && mode === 'publishing'),
      unfinished: count.open,
      waiting: count.waiting,
      open: (fromMenu) => openPanel(panel, fromMenu),
    }
  })
  const byMode = new Map(result.map((e) => [e.id, e]))
  for (const recipe of recipes) {
    const name = (recipe.versions[recipe.active - 1] ?? recipe.versions.at(-1)!).name
    const id = `custom:${recipe.id}` as const
    const entry: Capability = {
      id,
      label: name,
      recommended: false,
      hint: name + (recipe.active ? '' : ' · 已停用'),
      Icon: IconList,
      active: active === 'custom-work' && recipe.id === current,
      unfinished: counts[id]?.open,
      waiting: counts[id]?.waiting,
      open: () => void resume(root, recipe),
    }
    result.push(entry)
    byMode.set(id, entry)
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
      else openPanel(id as ActivityPanel, true)
      openWorkTaskTab(job.path, job.title)
    }
    if (custom && !byMode.has(id)) {
      const entry: Capability = {
        id,
        label: custom.name,
        Icon: IconList,
        hint: '本机缺少模板，打开已有工作',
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
