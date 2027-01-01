import { useEffect, type ReactNode } from 'react'
import { useAgentStore } from '../../stores/agent-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { MemoryPage } from './MemoryPage'
import { refreshMemoryPendingBadge, useMemoryLink } from './MemoryProposal'

export function MemoryAgentBanner() {
  const activeMode = useAgentStore((s) => {
    const c = s.conversations[s.activeConversationId]
    return c?.activeRunId && c.runPermission?.runId === c.activeRunId
      ? c.runPermission.mode
      : undefined
  })
  const settings = useSettingsStore((s) => s.settings)
  const mode = activeMode ?? settings.permissionMode
  const disabled = settings.disabledAgentToolModules.includes('personal-memory')
  return (
    <div className="settings-agent-banner" role="note">
      <strong>调整记忆</strong>
      <span>
        {disabled
          ? '个人记忆工具已禁用，请在左中栏手动管理。启用工具后，完全访问档下一轮可直接整理。'
          : mode === 'full'
            ? '完全访问 · 可管理私人和停用条目，查阅的内容会发送给当前模型。'
            : (mode === 'auto' ? '自动' : '严格') +
              '档 · 请在左中栏手动管理。切到完全访问后，下一轮可让右侧 Agent 直接整理。'}
      </span>
    </div>
  )
}

/** 启动后轻量拉取待同步/待撤回条目数，用于顶栏「记忆」徽标提示。 */
export function usePersonalMemoryPendingBadge(enabled: boolean): number {
  const count = useMemoryLink((s) => s.pendingCount)
  useEffect(() => {
    if (!enabled || !window.cclinkStudio?.personalApp?.memory) return
    const unsubscribe = window.cclinkStudio.personalApp.onMemoryChanged?.(refreshMemoryPendingBadge)
    refreshMemoryPendingBadge()
    const timer = window.setInterval(refreshMemoryPendingBadge, 15_000)
    return () => {
      unsubscribe?.()
      window.clearInterval(timer)
    }
  }, [enabled])
  return count
}

export interface PersonalMemoryPanelProps {
  suspended?: boolean
  sidebarVisible: boolean
  sidebarWidth: number
  resizeHandle?: ReactNode
}

/** 记忆固定空间的左栏和中栏，右栏由统一 AgentWorkspace 提供。 */
export function PersonalMemoryPanel({
  suspended,
  sidebarVisible,
  sidebarWidth,
  resizeHandle,
}: PersonalMemoryPanelProps): React.ReactElement | null {
  const open = useAppPageStore((s) => s.page === 'memory')
  const close = () => useAppPageStore.getState().showWorkbench()

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229
      )
        return
      if (document.querySelector('dialog[open]')) return
      if (event.target instanceof Element && event.target.closest('.agent-side-shell')) return
      event.preventDefault()
      useAppPageStore.getState().showWorkbench()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!open && !suspended) return null
  return (
    <section id="studio-memory-page" className="studio-memory-panel" aria-label="个人记忆">
      <MemoryPage
        shell={{
          sidebarVisible,
          sidebarWidth,
          resizeHandle,
          onClose: close,
        }}
      />
    </section>
  )
}
