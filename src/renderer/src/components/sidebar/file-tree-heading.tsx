import { IconRefresh } from '../common/Icons'
import type { ReactNode } from 'react'

export function FileTreeHeading({
  onRefresh,
  refreshHint,
  busy,
  children,
}: {
  onRefresh: () => void
  refreshHint?: string
  busy?: boolean
  children?: ReactNode
}): React.ReactElement {
  return (
    <>
      <strong className="file-tree-title">文件</strong>
      {children}
      <button
        type="button"
        className="file-tree-toolbar-btn"
        onClick={onRefresh}
        disabled={busy}
        aria-label="刷新文件树"
        title={refreshHint ? '刷新文件树 · ' + refreshHint : '刷新文件树'}
      >
        <IconRefresh size={13} />
      </button>
    </>
  )
}
