import { useEffect, type ReactNode } from 'react'
import { useAppPageStore } from '../../stores/app-page-store'
import { MemoryPage } from './MemoryPage'
import { refreshMemoryPendingBadge, useMemoryLink } from './MemoryProposal'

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
