import { ActivityCircuitIcon } from './activity-bar-icons'
import { projectView } from '@shared/project-view'
import { capabilityCatalog } from '@shared/file-capabilities'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import type { ComponentType } from 'react'
import { type WorkModeEntry, WORK_MODE_ENTRIES } from '../../features/history/work-modes'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import type { ActivityPanel } from '../../types'
import { IconList } from '../common/Icons'
import {
  openCapability,
  useCapabilities,
} from '../../features/custom-capability/custom-capability-store'
import type { Capability } from './capability-grid'

export function projectCapability(root: WorkspaceRef, entry: Capability): Capability {
  if (root.kind !== 'remote' || projectView(root, entry.id).supported) return entry
  // Keep only presentation metadata. Local actions, badges and selection never travel with it.
  const { id, label, Icon, hint } = entry
  return {
    id,
    label,
    Icon,
    hint,
    reason: '需要本地项目',
    directoryOnly: true,
    legacy: false,
    recommended: false,
    open: () => {},
  }
}

export function useWorkCapabilities(
  root: WorkspaceRef,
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
  const custom = catalogRoot && sameWorkspaceIdentity(catalogRoot, root) ? items : []
  const result: Capability[] = []
  for (const definition of capabilityCatalog(custom)) {
    if (definition.source === 'builtin') {
      if (definition.id === 'circuit-design') {
        const id = 'circuit-design'
        result.push(
          projectCapability(root, {
            id,
            label: '电路设计',
            hint: '用 KiCad 画图、看板子和准备下单文件',
            Icon: ActivityCircuitIcon,
            panel: true,
            active: active === id,
            legacy: false,
            recommended: workspaceType === 'electronics',
            open: () => openPanel(id),
          }),
        )
        continue
      }
      const entry = WORK_MODE_ENTRIES.find((m) => m.panel === definition.sidebar)
      if (!entry) continue
      const { panel, mode, label, hint } = entry
      result.push(
        projectCapability(root, {
          id: panel,
          label,
          hint,
          Icon: icons[mode],
          panel: true,
          active: active === panel,
          legacy: mode !== 'board-check',
          recommended:
            (mode === 'ai-video' && !standardGeneral) ||
            mode === 'writing' ||
            (workspaceType === 'electronics' && (mode === 'part-edit' || mode === 'board-check')),
          open: () => openPanel(panel),
        }),
      )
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
  return result
}
