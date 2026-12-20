import type { ComponentType } from 'react'
import type { WorkTaskMode } from '@shared/work-task/work-task-file'
import {
  DEFAULT_WORK_MODES,
  type WorkModeCounts,
  type WorkModeCount,
} from '../../features/work-task/work-modes'
import {
  openSetup,
  resume,
  useLibrary,
  useReviewPanels,
} from '../../features/work-task/custom/mode-library'
import { useUIStore, type WorkModeKey } from '../../stores/ui-store'
import type { ActivityPanel } from '../../types'
import { IconList, IconPlus } from '../common/Icons'
import { ActivityButton, EntryMenu } from './activity-entry'

type ModeIcon = ComponentType<{ size?: number }>
type Entry = {
  key: WorkModeKey
  name: string
  hint: string
  Icon: ModeIcon
  active: boolean
  count?: WorkModeCount
  open: (fromMenu: boolean) => void
}

function waitingDot(waiting: number, label: string) {
  if (!waiting) return null
  const description = `${label}：${waiting} 件等你确认`
  return (
    <span className="project-mode-dot" role="status" aria-label={description} title={description} />
  )
}

export function ProjectModeGrid({
  root,
  counts,
  icons,
  onSelect,
}: {
  root: string
  counts: WorkModeCounts | null
  icons: Record<WorkTaskMode, ModeIcon>
  onSelect: (id: ActivityPanel) => void
}) {
  const hidden = useUIStore((s) => s.hiddenWorkModes)
  const setHidden = useUIStore((s) => s.setWorkModeHidden)
  const active = useUIStore((s) => s.activePanel)
  const current = useReviewPanels((s) => s.recipeId)
  const recipes = useLibrary(root)
  const modes: Entry[] = DEFAULT_WORK_MODES.map(({ panel, mode, label, hint }) => ({
    key: panel,
    name: label,
    hint,
    Icon: icons[mode],
    active: active === panel,
    count: counts?.[mode],
    open: (fromMenu) => {
      if (fromMenu && active === panel) useUIStore.getState().showPanel(panel)
      else onSelect(panel)
    },
  }))
  for (const recipe of recipes) {
    const name = (recipe.versions[recipe.active - 1] ?? recipe.versions.at(-1)!).name
    const key = `custom:${recipe.id}` as const
    modes.push({
      key,
      name,
      hint: recipe.active ? name : name + ' · 已停用',
      Icon: IconList,
      active: active === 'custom-work' && current === recipe.id,
      count: counts?.[key],
      open: () => void resume(root, recipe),
    })
  }
  const visible = modes.filter((m) => !hidden.includes(m.key))
  const waiting = modes.reduce(
    (n, m) => n + (hidden.includes(m.key) ? (m.count?.waiting ?? 0) : 0),
    0,
  )
  const selected =
    !visible.some((m) => m.active) && (active === 'custom-work' || modes.some((m) => m.active))
  const keys = modes.map((m) => m.key)
  function button(m: Entry, fromMenu: boolean) {
    const status = m.count?.open
      ? ` · ${m.count.open} 件未完成${m.count.waiting ? '，' + m.count.waiting + ' 件等你确认' : ''}`
      : ''
    return (
      <ActivityButton
        key={m.key}
        Icon={m.Icon}
        label={m.name}
        active={m.active}
        aria-pressed={m.active}
        title={m.hint + status}
        className="project-mode-button"
        contextId={m.key}
        onClick={() => m.open(fromMenu)}
      >
        {waitingDot(m.count?.waiting ?? 0, m.name)}
        {fromMenu && !!m.count?.open && <small>{m.count.open}</small>}
      </ActivityButton>
    )
  }
  return (
    <>
      {visible.map((m) => button(m, false))}
      <EntryMenu
        label="模式"
        alignToGrid
        className="activity-mode project-mode-trigger"
        active={selected}
        trigger={
          <>
            <IconList size={18} />
            <span className="activity-bar-label activity-mode-label">模式</span>
            {waitingDot(waiting, '隐藏的工作模式')}
          </>
        }
      >
        <div className="project-mode-manager">
          <div className="project-mode-heading">
            <strong>工作模式</strong>
            <button type="button" data-keep-open onClick={() => setHidden(keys, true)}>
              全部隐藏
            </button>
            <button type="button" data-keep-open onClick={() => setHidden(keys, false)}>
              全部显示
            </button>
          </div>
          <div className="project-mode-caption">
            <span>点击名称打开</span>
            <span>顶部显示</span>
          </div>
          <div className="project-mode-options">
            {modes.map((m) => (
              <div className="project-mode-option" key={m.key}>
                {button(m, true)}
                <label title={'在顶部显示' + m.name}>
                  <input
                    type="checkbox"
                    checked={!hidden.includes(m.key)}
                    aria-label={'在顶部显示' + m.name}
                    onChange={(event) => setHidden(m.key, !event.target.checked)}
                  />
                </label>
              </div>
            ))}
          </div>
          <button
            className="activity-bar-icon project-mode-new"
            type="button"
            aria-label="新建工作模式"
            onClick={() => openSetup()}
          >
            <IconPlus size={16} />
            新建工作模式
          </button>
        </div>
      </EntryMenu>
    </>
  )
}
