import { useUIStore } from '../../stores'
import { openWorkTaskTab } from '../task-tabs/task-actions'
import { useProjectAffairs } from './use-project-affairs'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import './project-affair.css'

export function ProjectAffairSidebar() {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const { items, refresh, listError } = useProjectAffairs(
    workspace.kind === 'local' ? workspace.path : null,
  )
  const currentPath = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath)
  return (
    <div className="project-affair-sidebar" aria-label="交办">
      <div className="handoff-tree-group-head">
        <span>本项目交办 ({items.length})</span>
        <button
          title={workspace.kind === 'remote' ? '远程项目暂不支持运行本地交办' : '交办一件新事'}
          aria-label="交办一件新事"
          disabled={workspace.kind === 'remote'}
          onClick={newProjectAffair}
        >
          ＋
        </button>
        <button title="刷新" aria-label="刷新交办" onClick={() => void refresh()}>
          ↻
        </button>
      </div>
      <div className="handoff-tree-list" role="tree" aria-label="交办">
        {listError && (
          <small role="alert" className="handoff-side-note">
            {listError}
          </small>
        )}
        {items.map((item) => (
          <div key={item.path} role="treeitem" data-project-affair={item.id}>
            <button
              className={
                'handoff-tree-row project-affair-row' +
                (currentPath === item.path ? ' current' : '')
              }
              disabled={!!item.error}
              title={item.error ?? item.path}
              onClick={() => openWorkTaskTab(item.path, item.title)}
            >
              <span className="handoff-tree-kind">{item.kind === 'work' ? '◎' : '◈'}</span>
              <span className="handoff-tree-name">{item.title}</span>
            </button>
            <small className="handoff-tree-state" style={{ paddingLeft: 30 }}>
              {item.error ?? item.activity ?? '手动讨论'}
            </small>
          </div>
        ))}
        {!items.length && !listError && (
          <small className="handoff-side-note">
            {workspace.kind === 'remote' ? (
              '远程项目暂不支持运行本地交办。'
            ) : (
              <>
                本项目还没有交办。
                <button className="handoff-link" onClick={newProjectAffair}>
                  交办一件
                </button>
              </>
            )}
          </small>
        )}
      </div>
    </div>
  )
}

function newProjectAffair() {
  useUIStore.getState().showPanel('handoffs')
  useTabStore.getState().openTab({
    type: 'work-task',
    title: '新建交办',
    icon: '◈',
    workTaskDraft: { kind: 'affair', resources: [] },
    forceNew: true,
  })
}
