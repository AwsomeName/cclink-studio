import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

export function FileTreeHeading(): React.ReactElement {
  const diary = useWorkspaceStore((s) => s.settingsSnapshot?.settings.type === 'diary')
  if (diary) return <strong className="file-tree-title">文件</strong>
  return (
    <button
      type="button"
      className="file-tree-title file-tree-back"
      title="返回项目导览"
      onClick={() => useUIStore.getState().showProjectNav()}
    >
      ‹ 文件
    </button>
  )
}
