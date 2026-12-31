import { capabilityCatalog } from '@shared/file-capabilities'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import type { ComponentType } from 'react'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import {
  type WorkModeEntry,
  WORK_MODE_ENTRIES,
  countWorkByMode,
} from '../../features/work-task/work-modes'
import { openWorkTaskTab } from '../../features/task-tabs/task-actions'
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
  root: WorkspaceRef,
  jobs: WorkTaskListItemDto[],
  icons: Record<WorkModeEntry['mode'], ComponentType<{ size?: number }>>,
  openPanel: (id: ActivityPanel, destination?: 'existing-work') => void,
  workspaceType: string,
  standardGeneral: boolean,
): Capability[] {
  const active = useUIStore((s) => s.activePanel)
  const catalogRoot = useCapabilities((s) => s.root)
  const items = useCapabilities((s) => s.items)
  const sessions = useCapabilities((s) => s.sessions)
  const selected = useCapabilities((s) => s.selected)
  const confirmations = useAgentStore((s) => s.pendingConfirmations)
  if (root.kind === 'global') return []
  const legacyJobs = jobs.filter((j) => j.mode === 'part-edit' || j.mode === 'board-check')
  const counts = countWorkByMode(legacyJobs)
  const custom = catalogRoot && sameWorkspaceIdentity(catalogRoot, root) ? items : []
  const result: Capability[] = []
  for (const definition of capabilityCatalog(custom, root.kind === 'local')) {
    if (definition.source === 'builtin') {
      const entry = WORK_MODE_ENTRIES.find((m) => m.panel === definition.sidebar)
      if (!entry) continue
      const { panel, mode, label, hint } = entry
      const count = counts[mode]
      result.push({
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
      })
      continue
    }
    const item = custom.find((i) => i.identity === definition.id)
    if (!item) continue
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
  if (root.kind === 'remote') return result
  const byMode = new Map(result.map((e) => [e.id, e]))
  for (const job of legacyJobs) {
    const id = WORK_MODE_ENTRIES.find((m) => m.mode === (job.mode ?? 'writing'))?.panel
    if (!id) continue
    const show = () => {
      openPanel(id, 'existing-work')
      openWorkTaskTab(job.path, job.title)
    }
    const entry = byMode.get(id)
    if (entry && job.status === 'waiting') {
      entry.pending ??= []
      entry.pending.push({ path: job.path, title: job.title, open: show })
    }
  }
  return result
}
