import React from 'react'
import { ActivityRolesIcon } from '../../components/activity-bar/activity-bar-icons'
export function HostBotTopbarEntry() {
  return (
    <>
      <button
        type="button"
        className="app-topbar-icon app-topbar-panel"
        popoverTarget="host-bot-preview"
        aria-label="主机 Bot"
        title="主机 Bot · V2"
      >
        <ActivityRolesIcon /> Bot
      </button>
      <div className="bot-ui bot-preview" id="host-bot-preview" popover="auto">
        <header>
          <strong>主机级全局 Bot</strong>
          <button popoverTarget="host-bot-preview" popoverTargetAction="hide" aria-label="关闭说明">
            ×
          </button>
        </header>
        <p>V2 即将推出，当前可在本地项目左栏使用项目 Bot。</p>
      </div>
    </>
  )
}
