import { useEffect, useState } from 'react'
import { IconBots, IconNewBot } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useAppPageStore } from '../../stores/app-page-store'
import { useUIStore } from '../../stores/ui-store'
import { createBotInActiveProject } from './owner-contacts'
import { useProjectBlockers } from './owner-signals'
import { useOwnerPrefs } from './owner-status'

/** 打开左栏「Bot」；Agent 占着中间时先回右栏，与左侧导航点「Bot」一致。 */
export function showBotList(toggle: boolean): void {
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'center') {
    ui.setAgentPanelMode('right', 'user')
    ui.showPanel('bots')
  } else if (toggle) ui.setActivePanel('bots')
  else ui.showPanel('bots')
}

/**
 * 顶栏右侧 Bot 快捷入口（ADR 0048 §4 修订，2026-12-12）。
 * 「Bot 列表」只是左栏「工作 → Bot」的快捷键，不另建列表；「新建 Bot」只建在当前项目。
 */
export function BotTopbarActions({ reveal }: { reveal: () => void }): React.ReactElement {
  const onWorkbench = useAppPageStore((s) => s.page === 'workbench')
  const listOn = useUIStore((s) => s.sidebarVisible && s.activePanel === 'bots') && onWorkbench
  const { total: red, urgent } = useProjectBlockers()
  const showCount = useOwnerPrefs((s) => s.prefs?.reminders.topbarCount ?? true)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    void useOwnerPrefs.getState().load()
  }, [])
  const listLabel = listOn ? '收起 Bot 列表' : '本项目 Bot 列表'
  return (
    <div className="app-topbar-bot-actions" role="group" aria-label="Bot 操作">
      <button
        type="button"
        data-bot-list-button
        className="app-topbar-icon app-topbar-bot-list"
        aria-pressed={listOn}
        aria-controls="workspace-sidebar"
        title={listLabel}
        aria-label={red ? `${listLabel} · 本项目 ${red} 件交办卡住等你` : listLabel}
        onClick={() => showBotList(true)}
      >
        <IconBots size={16} />
        {red > 0 &&
          (urgent && showCount ? (
            <span className="app-topbar-bot-count" aria-hidden>
              {urgent > 99 ? '99+' : urgent}
            </span>
          ) : (
            <span className={'app-topbar-bot-dot' + (urgent ? ' urgent' : '')} aria-hidden />
          ))}
      </button>
      <button
        type="button"
        className="app-topbar-icon app-topbar-bot-new"
        title="在当前项目新建 Bot"
        aria-label="新建 Bot"
        disabled={creating}
        onClick={async () => {
          reveal()
          setCreating(true)
          try {
            await createBotInActiveProject()
          } catch (e) {
            useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
            // 原因同时留在 Bot 列表里，方便处理。
            showBotList(false)
          } finally {
            setCreating(false)
          }
        }}
      >
        <IconNewBot size={16} />
      </button>
    </div>
  )
}
