import { useEffect, type ReactNode } from 'react'
import { remaining } from '@shared/personal-memory'
import { useAppPageStore } from '../../stores/app-page-store'
import { MemoryPage } from './MemoryPage'
import { useMemoryLink } from './MemoryProposal'

const targets = ['github', 'cloudflare'] as const

/** 启动后轻量拉取待同步/待撤回条目数，用于顶栏「记忆」徽标提示。 */
export function usePersonalMemoryPendingBadge(enabled: boolean): number {
  const count = useMemoryLink((s) => s.pendingCount)
  useEffect(() => {
    if (!enabled || !window.cclinkStudio?.personalApp?.memory) return
    let live = true
    const refresh = () => {
      void window.cclinkStudio.personalApp
        .memory({ op: 'list' })
        .then((res) => {
          if (!live || !('view' in res)) return
          const ids = new Set(
            targets.flatMap((t) => {
              const diff = remaining(res.view, t)
              return [...diff.remove, ...diff.send.map((e) => e.id)]
            }),
          )
          useMemoryLink.setState({ pendingCount: ids.size })
        })
        .catch(() => {})
    }
    refresh()
    const timer = window.setInterval(refresh, 15_000)
    return () => {
      live = false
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
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const panel = document.getElementById('studio-memory-page')
      if (panel?.querySelector('dialog[open]')) return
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
