import { type ActiveSettingsSection, useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { workspaceRefLabel } from '@shared/workspace-ref'

const FIXED_SPACES = [
  ['personal', '我的空间'],
  ['company', '我的公司'],
  ['hub', '项目管理'],
  ['hosts', '主机'],
] as const

/** Studio 全局设置三栏模式下，右侧统一 Agent 面板顶部的作用域提示条。 */
export function SettingsAgentBanner({
  section: sectionOverride,
}: {
  section?: ActiveSettingsSection
} = {}): React.ReactElement {
  const storeSection = useAppPageStore((s) => s.settingsActiveSection)
  const section = sectionOverride ?? storeSection
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const path = ref.kind === 'local' ? ref.path : undefined
  // 固定空间用顶栏的固定名称，其他项目用项目名。
  const fixed = FIXED_SPACES.find(([role]) => path && spaces?.[role]?.workspacePath === path)
  const workspaceLabel =
    fixed?.[1] ??
    ((path && snapshot?.workspacePath === path && snapshot.settings.name?.trim()) ||
      workspaceRefLabel(ref))
  const sectionText = section
    ? `Studio 全局设置 › ${section.group} › ${section.label}`
    : 'Studio 全局设置'

  return (
    <div className="settings-agent-banner" role="note" aria-label="设置页对话上下文说明">
      <strong>当前对话所属：{workspaceLabel}</strong>
      <span>正在查看 {sectionText}（全局生效，不打断当前对话）</span>
    </div>
  )
}
