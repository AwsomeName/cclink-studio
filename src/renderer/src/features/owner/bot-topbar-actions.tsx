import { useEffect, useState } from 'react'
import { IconBots, IconPanelLeft, IconPlus } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import {
  leaveBlocked,
  useAppPageStore,
  waitForSettingsNavigationIdle,
} from '../../stores/app-page-store'
import { useUIStore } from '../../stores/ui-store'
import { createBotInActiveProject } from './owner-contacts'
import { useOwnerPrefs } from './owner-status'
import { topbarPendingCount, useProjectBlockers } from './owner-signals'
import { useTabStore } from '../../stores/tab-store'
import { openOwnerAffair, openOwnerDesk, revealCurrentChat } from './owner-workbench'
import { useAgentStore } from '../../stores/agent-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches } from './affair-home'
import { useProfileLocations } from './home-locations'

/** 打开左栏「Bot」；Agent 占着中间时先回右栏，与左侧导航点「Bot」一致。 */
export function showBotList(toggle: boolean): void {
  const applyPanel = (allowToggle: boolean): void => {
    const ui = useUIStore.getState()
    if (ui.agentPanelMode === 'center') {
      ui.setAgentPanelMode('right', 'user')
      ui.showPanel('bots')
    } else if (allowToggle) ui.setActivePanel('bots')
    else ui.showPanel('bots')
  }
  const app = useAppPageStore.getState()
  if (app.page === 'settings' || app.settingsIntent === 'settings') {
    // 有未保存草稿时先确认，确认后继续打开 Bot 列表；此时只展示，不收起。
    if (leaveBlocked(() => showBotList(false))) return
    app.showWorkbench()
    if (useAppPageStore.getState().page === 'settings') {
      void waitForSettingsNavigationIdle().then(() => {
        if (useAppPageStore.getState().page === 'settings') return
        applyPanel(false)
      })
      return
    }
    toggle = false
  }
  applyPanel(toggle)
}

/**
 * 顶栏右侧 Bot 快捷入口（ADR 0048 §4 修订，2026-12-12）。
 * 「Bot 列表」只是左栏「工作 → Bot」的快捷键，不另建列表；「新建 Bot」只建在当前项目。
 */
export function BotTopbarActions({
  reveal,
  visible,
  collapse,
}: {
  reveal: () => void
  visible: boolean
  collapse: () => void
}): React.ReactElement {
  const onWorkbench = useAppPageStore((s) => s.page === 'workbench')
  const listOn = useUIStore((s) => s.sidebarVisible && s.activePanel === 'bots') && onWorkbench
  const { total, blocked } = useProjectBlockers()
  const countEnabled = useOwnerPrefs((s) => s.prefs?.reminders.topbarCount)
  useEffect(() => {
    void useOwnerPrefs.getState().load()
  }, [])
  const active = useAgentStore((s) => s.activeConversationId)
  const viewed = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.ownerAffair?.affairId,
  )
  const displayedExcerpt = blocked.some((a) => a.id === viewed && !a.ownerId && !a.research)
  // 旧交办的待决卡片叠在普通对话上，只影响角标，不改变当前会话。
  const excerptVisible =
    useUIStore((s) => s.agentPanelMode !== 'hidden' && s.agentContentMode === 'chat') &&
    displayedExcerpt &&
    onWorkbench
  const badgeCount = topbarPendingCount(total, visible || excerptVisible, countEnabled)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef),
    spaces = useFixedSpacesStore((s) => s.spaces)
  const locations = useProfileLocations()
  const bots = useOwnerProfiles((s) => s.items).filter((p) =>
    homeMatches(p.workspaceHome, workspace, spaces, locations[p.id]),
  )
  const [creating, setCreating] = useState(false)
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
        aria-label={listLabel}
        onClick={() => showBotList(true)}
      >
        <IconPanelLeft size={15} />
      </button>
      <button
        type="button"
        data-bot-panel-button
        className="app-topbar-icon app-topbar-panel"
        aria-label="Bot 面板"
        aria-pressed={visible}
        title="Bot 面板"
        onClick={() => {
          if (visible) return collapse()
          const id =
            blocked.find((a) => a.ownerId)?.ownerId ??
            bots.find((p) => 'owner-desk-' + p.id === active)?.id ??
            bots[0]?.id
          if (id) {
            reveal()
            void openOwnerDesk(id)
          } else if (blocked.length) {
            const open = () => {
              if (leaveBlocked(open)) return
              if (useAppPageStore.getState().page === 'settings')
                useAppPageStore.getState().showWorkbench()
              reveal()
              openOwnerAffair(blocked[0].id)
              revealCurrentChat()
            }
            open()
          } else showBotList(false)
        }}
      >
        <IconBots size={15} />
        <span className="app-topbar-panel-label">Bot</span>
        {badgeCount > 0 && <span className="app-topbar-bot-count">{badgeCount}</span>}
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
            // 若点击前刚从设置固定空间触发返回工作台，先等来源工作空间恢复完成，避免把新 Bot 建进设置空间。
            await waitForSettingsNavigationIdle()
            if (useAppPageStore.getState().page === 'settings') return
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
        <IconPlus size={14} />
      </button>
    </div>
  )
}
