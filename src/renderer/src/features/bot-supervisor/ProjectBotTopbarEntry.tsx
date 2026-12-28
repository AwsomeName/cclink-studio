import React from 'react'
import { IconBots } from '../../components/common/Icons'
import { useUIStore } from '../../stores/ui-store'
import type { useBotSupervisor } from './use-bot-supervisor'

export function ProjectBotTopbarEntry({
  supervisor: { workspace, snapshot, notice },
  active,
  disabled,
}: {
  supervisor: ReturnType<typeof useBotSupervisor>
  active: boolean
  disabled: boolean
}) {
  const supported = workspace?.kind === 'local'
  const pending = snapshot?.pendingCount ?? 0
  const status = !supported
    ? '仅支持本地普通项目'
    : !snapshot
      ? notice
        ? '项目未加载'
        : '正在读取项目…'
      : snapshot.enabled
        ? '已开启'
        : '未开启'
  const pendingLabel = pending > 0 ? pending + ' 件督导事务待处理' : undefined
  const description = [status, pendingLabel, active && '点击返回项目导览']
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      className="app-topbar-icon app-topbar-panel"
      aria-label="项目 Bot"
      aria-description={description}
      aria-pressed={active}
      title={'项目 Bot · ' + description}
      disabled={!supported || disabled}
      onClick={() => {
        const ui = useUIStore.getState()
        if (active) ui.showProjectNav()
        else ui.showPanel('project-bot')
      }}
    >
      <IconBots size={15} />
      <span className="app-topbar-panel-label">Bot</span>
      {pendingLabel && (
        <span className="app-topbar-bot-count" role="status" aria-label={pendingLabel}>
          {pending > 99 ? '99+' : pending}
        </span>
      )}
    </button>
  )
}
