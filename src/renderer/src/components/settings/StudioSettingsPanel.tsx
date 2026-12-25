import type { ReactNode } from 'react'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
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
  // 设置页打开时隐藏原生浏览器视图，防止浮在设置表单上方。
  useFloatingSurfaceRegistration(open)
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
