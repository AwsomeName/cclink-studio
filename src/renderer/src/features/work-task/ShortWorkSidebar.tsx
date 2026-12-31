import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  WORK_TASK_STATUS_LABEL,
  type WorkTaskMode,
  type WorkTaskStatus,
} from '@shared/work-task/work-task-file'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores'
import { IconPlus, IconRefresh } from '../../components/common/Icons'
import { openNewWorkTaskForm, openWorkTaskTab } from '../task-tabs/task-actions'
import { ProductSetup } from '../cad/product-design/ProductAssembly'
import { belongsToMode } from './work-modes'
import './work-task.css'

type Filter = 'open' | 'waiting' | 'all'

interface FolderNode {
  name: string
  path: string
  folders: FolderNode[]
  tasks: WorkTaskListItemDto[]
}

const FILTERS: Array<[Filter, string]> = [
  ['open', '未完成'],
  ['waiting', '等你确认'],
  ['all', '全部'],
]
const FILTER_KEY = 'cclink-studio.short-work.filter'

function matches(item: WorkTaskListItemDto, filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'waiting') return item.status === 'waiting'
  return item.status !== 'done' && item.status !== 'dropped'
}

function buildTree(items: WorkTaskListItemDto[]): FolderNode {
  const root: FolderNode = { name: '', path: '', folders: [], tasks: [] }
  for (const item of items) {
    const parts = item.relativePath.split('/')
    parts.pop()
    let node = root
    for (const part of parts) {
      const path = node.path ? `${node.path}/${part}` : part
      let next = node.folders.find((folder) => folder.name === part)
      if (!next) {
        next = { name: part, path, folders: [], tasks: [] }
        node.folders.push(next)
      }
      node = next
    }
    node.tasks.push(item)
  }
  const sort = (node: FolderNode): void => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    node.folders.forEach(sort)
  }
  sort(root)
  return root
}

function count(node: FolderNode): number {
  return node.tasks.length + node.folders.reduce((sum, folder) => sum + count(folder), 0)
}

export function StatusDot({ status }: { status: WorkTaskStatus | null }): React.ReactElement {
  return <span className={`work-task-dot work-task-dot-${status ?? 'broken'}`} aria-hidden="true" />
}

/**
 * The 正在做 list of a capability: the project's .work.md files of one 做法 as a folder tree
 * (ADR 0035). Without `mode` it lists every work file.
 */
export function ShortWorkSidebar({
  workspaceRef,
  mode,
  label = '能力',
}: {
  workspaceRef: WorkspaceRef
  mode?: WorkTaskMode
  /** The entry's name, e.g. 视频创作. */
  label?: string
}): React.ReactElement {
  const [items, setItems] = useState<WorkTaskListItemDto[] | null>(null)
  const [warning, setWarning] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [filter, setFilterState] = useState<Filter>(() => {
    try {
      const saved = localStorage.getItem(FILTER_KEY)
      return saved === 'waiting' || saved === 'all' ? saved : 'open'
    } catch {
      return 'open'
    }
  })
  const activePath = useTabStore((state) => {
    const tab = state.tabs.find((item) => item.id === state.activeTabId)
    return tab?.type === 'work-task' ? (tab.filePath ?? null) : null
  })
  const local = workspaceRef.kind === 'local'
  const root = workspaceRef.kind === 'local' ? workspaceRef.path : null

  const request = useRef(0)
  const refresh = useCallback(async () => {
    const ticket = ++request.current
    if (!local) return
    const result = await window.cclinkStudio.workTask.list()
    if (ticket !== request.current) return
    if (result.success) {
      setItems(mode ? result.data.filter((item) => belongsToMode(item, mode)) : result.data)
      setWarning(result.warning)
      setError(null)
    } else setError(result.error)
  }, [local, mode])

  useEffect(() => {
    setItems(null)
    setWarning(undefined)
    setError(null)
    void refresh()
    // 外部编辑器改了任务文件时，回到 Studio 就重新读取。
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    const unsubscribe = window.cclinkStudio.workTask.onChanged((changedRoot) => {
      if (changedRoot === root) void refresh()
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      unsubscribe()
    }
  }, [refresh, root])

  const setFilter = (next: Filter): void => {
    setFilterState(next)
    try {
      localStorage.setItem(FILTER_KEY, next)
    } catch {
      // Remembering the filter is only a convenience.
    }
  }

  const visible = useMemo(
    () =>
      (items ?? []).filter(
        (item) => matches(item, filter) || (mode === 'part-edit' && item.path === activePath),
      ),
    [items, filter, activePath, mode],
  )
  const tree = useMemo(() => buildTree(visible), [visible])
  const hiddenCount = (items?.length ?? 0) - visible.length

  useEffect(() => {
    if (mode === 'part-edit' && activePath) setCollapsed(new Set())
  }, [mode, activePath])
  const [configure, setConfigure] = useState<string | null>(null)
  const startNew = (): void =>
    mode === 'part-edit'
      ? setConfigure(root)
      : openNewWorkTaskForm([], mode, { lockMode: true, label })
  const createLabel = '新建' + label

  const toggle = (path: string): void =>
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  const collapseAll = (): void => {
    const all = new Set<string>()
    const walk = (node: FolderNode): void => {
      for (const folder of node.folders) {
        all.add(folder.path)
        walk(folder)
      }
    }
    walk(tree)
    setCollapsed(all)
  }

  const renderFolder = (node: FolderNode, depth: number): React.ReactNode => (
    <>
      {node.folders.map((folder) => {
        const open = !collapsed.has(folder.path)
        return (
          <div key={`d:${folder.path}`} role="treeitem" aria-expanded={open}>
            <button
              type="button"
              className="work-task-tree-row work-task-tree-folder"
              style={{ paddingLeft: 8 + depth * 12 }}
              onClick={() => toggle(folder.path)}
            >
              <span className="work-task-tree-caret">{open ? '▾' : '▸'}</span>
              <span className="work-task-tree-name">{folder.name}</span>
              <span className="work-task-tree-count">{count(folder)}</span>
            </button>
            {open && <div role="group">{renderFolder(folder, depth + 1)}</div>}
          </div>
        )
      })}
      {node.tasks.map((task) => (
        <button
          type="button"
          role="treeitem"
          key={`t:${task.path}`}
          className={`work-task-tree-row work-task-tree-task${activePath === task.path ? ' active' : ''}`}
          style={{ paddingLeft: 8 + depth * 12 + 14 }}
          title={task.error ? `${task.relativePath}\n格式有误：${task.error}` : task.relativePath}
          onClick={() => openWorkTaskTab(task.path, task.title)}
        >
          <StatusDot status={task.status} />
          <span className="work-task-tree-name">{task.title}</span>
          <span className="work-task-tree-status">
            {task.error ? '格式有误' : task.status ? WORK_TASK_STATUS_LABEL[task.status] : ''}
          </span>
        </button>
      ))}
    </>
  )

  return (
    <div className="work-task-sidebar" aria-label={label}>
      {root && root === configure && mode === 'part-edit' && (
        <ProductSetup root={root} close={() => setConfigure(null)} />
      )}
      <div className="sidebar-header">
        <span className="sidebar-header-title">{label}</span>
        <span className="work-task-section-hint">单次</span>
        <button
          type="button"
          className="sidebar-header-action"
          onClick={startNew}
          disabled={!local}
          title={createLabel}
          aria-label={createLabel}
        >
          <IconPlus size={14} />
        </button>
        <button
          type="button"
          className="sidebar-header-action"
          onClick={() => void refresh()}
          disabled={!local}
          title="刷新"
          aria-label={`刷新${label}`}
        >
          <IconRefresh size={14} />
        </button>
        <button
          type="button"
          className="sidebar-header-action"
          onClick={collapseAll}
          title="全部折叠"
          aria-label="全部折叠"
        >
          ⊟
        </button>
      </div>
      {local && (
        <div className="work-task-filters" role="radiogroup" aria-label={`筛选${label}`}>
          {FILTERS.map(([value, label]) => (
            <button
              type="button"
              key={value}
              role="radio"
              aria-checked={filter === value}
              className={filter === value ? 'active' : ''}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {root && !error && warning && (
        <p role="alert" className="work-task-error">
          {warning}
        </p>
      )}
      <div className="work-task-tree" role="tree" aria-label={`${label}列表`}>
        {!local ? (
          <p className="work-task-empty">请先打开本地项目，再使用此能力。</p>
        ) : error ? (
          <p className="work-task-empty work-task-error">{error}</p>
        ) : items === null ? (
          <p className="work-task-empty">正在读取…</p>
        ) : items.length === 0 ? (
          warning ? null : (
            <div className="work-task-empty">
              {mode === 'part-edit' ? (
                <p>点下方「从项目文件选择 STEP」，核对装配并指定修改件。</p>
              ) : (
                <>
                  <p>还没有使用「{label}」创建的任务。</p>
                  <button type="button" className="sidebar-primary-button" onClick={startNew}>
                    新建{label}
                  </button>
                  <p className="muted">也可以在文件树里右键一个文件，选「对它使用能力」。</p>
                </>
              )}
            </div>
          )
        ) : visible.length === 0 ? (
          <p className="work-task-empty">
            没有{filter === 'waiting' ? '等你确认' : '未完成'}的任务。
            <button type="button" className="work-task-link" onClick={() => setFilter('all')}>
              查看全部 {items.length} 件
            </button>
          </p>
        ) : (
          renderFolder(tree, 0)
        )}
        {local && hiddenCount > 0 && visible.length > 0 && (
          <button
            type="button"
            className="work-task-link work-task-hidden"
            onClick={() => setFilter('all')}
          >
            另有 {hiddenCount} 件已筛掉
          </button>
        )}
      </div>
    </div>
  )
}
