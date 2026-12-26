import { useEffect, type ReactNode } from 'react'
import { useAppPageStore } from '../../stores/app-page-store'
import { MemoryPage } from './MemoryPage'
import { refreshMemoryPendingBadge, useMemoryLink } from './MemoryProposal'

/** 启动后轻量拉取待同步/待撤回条目数，用于顶栏「记忆」徽标提示。 */
export function usePersonalMemoryPendingBadge(enabled: boolean): number {
  const count = useMemoryLink((s) => s.pendingCount)
  useEffect(() => {
    if (!enabled || !window.cclinkStudio?.personalApp?.memory) return
    refreshMemoryPendingBadge()
    const timer = window.setInterval(refreshMemoryPendingBadge, 15_000)
    return () => {
      window.clearInterval(timer)
    }
  }, [enabled])
  return count
}

export interface PersonalMemoryPanelProps {
  sidebarVisible: boolean
  sidebarWidth: number
  resizeHandle?: ReactNode
}

/** 独立个人记忆视图：沿用 StudioSettingsPanel 模式只替换左栏与中栏，不动右侧对话面板与原项目工作台挂载。 */
export function PersonalMemoryPanel({
  sidebarVisible,
  sidebarWidth,
  resizeHandle,
}: PersonalMemoryPanelProps): React.ReactElement | null {
  const open = useAppPageStore((s) => s.page === 'memory')
  const close = () => useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })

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
      useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!open) return null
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
