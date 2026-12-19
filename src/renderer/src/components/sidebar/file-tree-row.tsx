import type { HTMLAttributes } from 'react'
import type { FileTreeNode } from '../../utils/workspace-tree'
import { FileTreeIcons } from './file-tree-icons'

// Share tree presentation without inheriting the local workspace's mutation handlers.
export function FileTreeRow({
  node,
  depth,
  selected,
  className = '',
  children,
  ...events
}: HTMLAttributes<HTMLDivElement> & {
  node: FileTreeNode
  depth: number
  selected: boolean
}) {
  return (
    <div
      role="treeitem"
      tabIndex={0}
      aria-selected={selected}
      aria-expanded={node.type === 'directory' ? Boolean(node.expanded) : undefined}
      className={`file-tree-item ${node.type} ${selected ? 'selected' : ''} ${className}`}
      style={{ paddingLeft: depth * 16 + 8 }}
      {...events}
    >
      <FileTreeIcons node={node} expanded={node.expanded} />
      {children}
    </div>
  )
}
