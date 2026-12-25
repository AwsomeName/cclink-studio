import type { ReactNode } from 'react'
import { useAppPageStore } from '../../stores/app-page-store'
import { SettingsPage } from './SettingsPage'
import './studio-settings-panel.css'

export interface StudioSettingsPanelProps {
  sidebarVisible: boolean
  sidebarWidth: number
  resizeHandle?: ReactNode
}

/** Studio 全局设置：融入 .main-area 统一左-中-右三栏（左栏导航 + 中栏内容，右栏共用 Agent/Bot 面板）。 */
export function StudioSettingsPanel({
  sidebarVisible,
  sidebarWidth,
  resizeHandle,
}: StudioSettingsPanelProps): React.ReactElement | null {
  const open = useAppPageStore((s) => s.page === 'settings')
  const section = useAppPageStore((s) => s.settingsSection)
  const request = useAppPageStore((s) => s.settingsRequest)
  const close = useAppPageStore((s) => s.showWorkbench)
  // 原生浏览器视图由 App 按当前页面隐藏。这里不登记为浮层，否则右栏的快捷键会全部失效。
  if (!open) return null
  return (
    <section id="studio-settings-page" className="studio-settings-panel" aria-label="Studio 设置">
      <SettingsPage
        initialSection={section}
        sectionRequest={request}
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
