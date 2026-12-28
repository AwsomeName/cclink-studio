import type { FixedSpaces } from '@shared/ipc/workspace-state'
import type { WorkspaceSettingsSnapshot } from '@shared/workspace-settings'
import { type WorkspaceRef, workspaceRefLabel } from '@shared/workspace-ref'
import { type ActiveSettingsSection, useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'

const FIXED_SPACES = [
  ['personal', '我的空间'],
  ['company', '我的公司'],
  ['hub', '项目管理'],
  ['hosts', '主机'],
  ['settings', 'Studio 设置'],
  ['memory', '记忆'],
] as const

export function resolveSettingsAgentWorkspaceLabel(
  ref: WorkspaceRef,
  spaces: FixedSpaces | null | undefined,
  snapshot?: WorkspaceSettingsSnapshot | null,
): string {
  const path = ref.kind === 'local' ? ref.path : undefined
  const fixed = FIXED_SPACES.find(([role]) => path && spaces?.[role]?.workspacePath === path)
  return (
    fixed?.[1] ??
    ((path && snapshot?.workspacePath === path && snapshot.settings.name?.trim()) ||
      workspaceRefLabel(ref))
  )
}

/** Studio 全局设置三栏模式下，右侧专属设置空间 Agent 面板顶部的作用域提示条。 */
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
  const workspaceLabel = resolveSettingsAgentWorkspaceLabel(ref, spaces, snapshot)
  const sectionText = section
    ? `Studio 全局设置 › ${section.group} › ${section.label}`
    : 'Studio 全局设置'

  return (
    <div className="settings-agent-banner" role="note" aria-label="设置页对话上下文说明">
      <strong>当前对话所属：{workspaceLabel}</strong>
      <span>正在查看 {sectionText}（专属设置空间，修改声明式配置实时生效）</span>
    </div>
  )
}
