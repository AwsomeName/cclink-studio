import { type ActiveSettingsSection, useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  useFixedSpacesStore,
  isHubWorkspace,
} from '../../features/workspace-open/fixed-spaces-store'
import { useInHosts } from '../../features/hosts/HostsRuntime'

function currentWorkspaceLabel(inHosts: boolean, hubWorkspace: boolean): string {
  if (inHosts) return '主机'
  if (hubWorkspace) return '项目管理'
  const state = useWorkspaceStore.getState()
  const ref = state.activeWorkspaceRef
  const customName = state.settingsSnapshot?.settings.name?.trim()
  if (customName) return customName
  if (ref.kind === 'remote')
    return ref.label || ref.path.split(/[\\/]/).filter(Boolean).at(-1) || ref.path || '远程项目'
  if (ref.kind === 'local') {
    const type = state.settingsSnapshot?.settings.type
    if (type === 'diary') return '我的空间'
    if (type === 'company') return '我的公司'
    return ref.path.split(/[\\/]/).filter(Boolean).at(-1) || ref.path
  }
  return '本机'
}

/** Studio 全局设置三栏模式下，右侧统一 Agent 面板顶部的作用域提示条。 */
export function SettingsAgentBanner({
  section: sectionOverride,
}: {
  section?: ActiveSettingsSection
} = {}): React.ReactElement {
  const storeSection = useAppPageStore((s) => s.settingsActiveSection)
  const section = sectionOverride ?? storeSection
  const activeWorkspaceRef = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const settingsSnapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const inHosts = useInHosts()
  const hubWorkspace = isHubWorkspace(activeWorkspaceRef, spaces)
  // 订阅 settingsSnapshot / activeWorkspaceRef 变化，确保切换工作区时名称同步刷新。
  void settingsSnapshot
  const workspaceLabel = currentWorkspaceLabel(inHosts, hubWorkspace)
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
