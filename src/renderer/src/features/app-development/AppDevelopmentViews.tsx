import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement, ReactNode } from 'react'
import type {
  ProductCasesActionInput,
  ProductCasesResult,
  ProductCasesSnapshot,
  ProductDefineActionInput,
  ProductDefineResult,
  ProductDevelopActionInput,
  ProductDevelopResult,
  ProductFeatureWorkflow,
  ProductIterateActionInput,
  ProductIterateResult,
  ProductIterateSnapshot,
  ProductNode,
  ProductSnapshot,
} from '@shared/app-development'
import { CasesStationView } from './CasesStationView'
import { DevelopStationView } from './DevelopStationView'
import { IterateStationView } from './IterateStationView'
import { MockupViewer } from './MockupViewer'
import './app-development.css'

export type ProductActionFeedback = {
  tone: 'ok' | 'error'
  text: string
  action?:
    | ProductDefineResult['action']
    | ProductDevelopResult['action']
    | ProductCasesResult['action']
    | ProductIterateResult['action']
}

export type AppDevelopmentViewProps = {
  snapshot: ProductSnapshot | null
  mockupOrigin?: string
  selected: ProductNode | null
  selectedState?: string | null
  notice: string
  checking?: boolean
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  casesReloadToken?: number
  /** Set when the selection is read through a reference. The source keeps ownership. */
  via: ProductNode | null
  onSelect: (node: ProductNode, via?: ProductNode, stateName?: string | null) => void
  onSelectState?: (node: ProductNode, stateName: string, via?: ProductNode) => void
  onDefineAction?: (input: ProductDefineActionInput) => Promise<ProductDefineResult | null>
  onDevelopAction?: (input: ProductDevelopActionInput) => Promise<ProductDevelopResult | null>
  onReadCases?: (featurePath: string) => Promise<ProductCasesSnapshot | null>
  onCasesAction?: (input: ProductCasesActionInput) => Promise<ProductCasesResult | null>
  onReadIterate?: (featurePath: string) => Promise<ProductIterateSnapshot | null>
  onIterateAction?: (input: ProductIterateActionInput) => Promise<ProductIterateResult | null>
  onClearFeedback?: () => void
  onRefresh: () => void
  onReveal: (node: ProductNode) => void
  onOverview: () => void
  revealVersion: number
  projectName?: string
  layout?: ProductTreeLayout
  onLayout?: (layout: ProductTreeLayout) => void
}

export type ProductTreeLayout = { closed: boolean; collapsed: string[] }
const OPEN_LAYOUT: ProductTreeLayout = { closed: false, collapsed: [] }

type TreeFilter = 'all' | 'pending' | 'undecided' | 'confirmed' | 'issues'
type StationKey = 'define' | 'develop' | 'cases' | 'iterate'

/** Survives a rename or move, unlike the path. */
const foldKey = (node: ProductNode): string =>
  node.featureId && node.id && (node.kind === 'screen' || node.kind === 'scene')
    ? `${node.featureId}/${node.id}`
    : (node.id ?? node.key)

type ProductIndex = {
  byKey: Map<string, ProductNode>
  byId: Map<string, ProductNode[]>
  byScopedId: Map<string, ProductNode[]>
  children: Map<string | null, ProductNode[]>
}

type TreeRow = {
  key: string
  /** 点击后选中的对象。引用行指向来源，来源不明时指向使用方以查看诊断。 */
  node: ProductNode
  parentKey: string | null
  level: number
  hasChildren: boolean
  expanded: boolean
  heading?: string
  isOverviewRow?: boolean
  stateName?: string
  reference?: { name: string; tag: string; broken: boolean; title: string }
  via?: ProductNode
}

const KIND_LABEL: Record<ProductNode['kind'], string> = {
  group: '分组',
  feature: '功能',
  screen: '画面',
  scene: '场景',
}

const NO_NODES: ProductNode[] = []

function buildIndex(nodes: ProductNode[]): ProductIndex {
  const byKey = new Map(nodes.map((node) => [node.key, node] as const))
  const byId = new Map<string, ProductNode[]>()
  const byScopedId = new Map<string, ProductNode[]>()
  const children = new Map<string | null, ProductNode[]>()
  for (const node of nodes) {
    if (node.id) {
      const list = byId.get(node.id)
      if (list) list.push(node)
      else byId.set(node.id, [node])

      if (node.featureId && (node.kind === 'screen' || node.kind === 'scene')) {
        const scoped = `${node.featureId}/${node.id}`
        const scopedList = byScopedId.get(scoped)
        if (scopedList) scopedList.push(node)
        else byScopedId.set(scoped, [node])
      }
    }
    const parent = node.parentKey !== null && byKey.has(node.parentKey) ? node.parentKey : null
    const siblings = children.get(parent)
    if (siblings) siblings.push(node)
    else children.set(parent, [node])
  }
  return { byKey, byId, byScopedId, children }
}

function resolveReferenceTargets(id: string, index: ProductIndex): ProductNode[] {
  if (id.includes('/')) {
    return index.byScopedId.get(id) ?? []
  }
  return index.byId.get(id) ?? []
}

function ancestorsOf(node: ProductNode, index: ProductIndex): ProductNode[] {
  const result: ProductNode[] = []
  const seen = new Set([node.key])
  let key = node.parentKey
  while (key !== null && !seen.has(key)) {
    seen.add(key)
    const parent = index.byKey.get(key)
    if (!parent) break
    result.unshift(parent)
    key = parent.parentKey
  }
  return result
}

/** 同一路径换成其他标识时不视为同一对象。 */
function findLive(selected: ProductNode | null, index: ProductIndex): ProductNode | null {
  if (!selected) return null
  const node = index.byKey.get(selected.key)
  return node && node.id === selected.id && node.kind === selected.kind ? node : null
}

function nodeMatchesQuery(node: ProductNode, query: string): boolean {
  const statesText = node.screenSpec?.states.map((s) => s.name).join(' ') ?? ''
  return `${node.number ?? ''} ${node.name}\n${node.path}\n${node.id ?? ''}\n${statesText}`
    .toLowerCase()
    .includes(query)
}

function nodeMatchesFilter(node: ProductNode, filter: TreeFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'issues') return node.issues.length > 0
  if (filter === 'pending') return (node.featureWorkflow?.pendingAsks ?? 0) > 0
  if (filter === 'confirmed') {
    if (node.kind === 'screen') return node.screenWorkflow?.confirmed === true
    if (node.kind === 'feature') return node.featureWorkflow?.designDone === true
    return false
  }
  if (filter === 'undecided') {
    if (node.kind === 'screen') return node.screenWorkflow?.confirmed === false
    if (node.kind === 'feature') {
      const wf = node.featureWorkflow
      return wf ? !wf.designDone && wf.total > 0 : false
    }
    return false
  }
  return true
}

function visibleReferences(node: ProductNode, index: ProductIndex, query: string): string[] {
  return [...new Set(node.references)].filter(
    (id) =>
      !query ||
      id.toLowerCase().includes(query) ||
      resolveReferenceTargets(id, index).some((target) => nodeMatchesQuery(target, query)),
  )
}

function matchingKeys(
  nodes: ProductNode[],
  index: ProductIndex,
  query: string,
  filter: TreeFilter,
): Set<string> | null {
  if (!query && filter === 'all') return null
  const keys = new Set<string>()
  for (const node of nodes) {
    const queryOk =
      !query || nodeMatchesQuery(node, query) || visibleReferences(node, index, query).length > 0
    const filterOk = nodeMatchesFilter(node, filter)
    if (!queryOk || !filterOk) continue
    keys.add(node.key)
    for (const parent of ancestorsOf(node, index)) keys.add(parent.key)
  }
  return keys
}

function targetsAreScreens(owner: ProductNode, index: ProductIndex): boolean {
  return owner.references.every((id) =>
    resolveReferenceTargets(id, index).every((target) => target.kind === 'screen'),
  )
}

function KindIcon({ kind }: { kind: ProductNode['kind'] }): ReactElement {
  const paths: Record<ProductNode['kind'], ReactNode> = {
    group: <path d="M2 4.5v8h12v-7H8L6.5 3.5H2z" />,
    feature: <path d="m8 2 5.5 3v6L8 14l-5.5-3V5zM2.5 5 8 8l5.5-3M8 8v6" />,
    screen: (
      <>
        <rect x="4" y="1.5" width="8" height="13" rx="1.5" />
        <path d="M7 12.5h2" />
      </>
    ),
    scene: <path d="M2 4h4l4 8h4M2 12h4l1-2M9 6l1-2h4" />,
  }
  return (
    <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
      {paths[kind]}
    </svg>
  )
}

function RefreshIcon(): ReactElement {
  return (
    <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13 5.5A5.5 5.5 0 1 0 13.5 9M13 2v3.5H9.5" />
    </svg>
  )
}

function RefreshButton({ onRefresh }: { onRefresh: () => void }): ReactElement {
  return (
    <button type="button" className="appdev-button" onClick={onRefresh}>
      <RefreshIcon />
      重新扫描
    </button>
  )
}

function displayNodeLabel(node: ProductNode): string {
  if (node.kind === 'screen' && node.screenIndex !== undefined) {
    return `${node.screenIndex}. ${node.name}`
  }
  if ((node.kind === 'group' || node.kind === 'feature') && node.number) {
    return `${node.number} ${node.name}`
  }
  return node.name
}

export function AppDevelopmentTree({
  snapshot,
  selected,
  selectedState,
  via,
  notice,
  onSelect,
  onSelectState,
  onRefresh,
  revealVersion,
  projectName,
  layout = OPEN_LAYOUT,
  onLayout,
}: AppDevelopmentViewProps): ReactElement {
  const nodes = snapshot?.nodes ?? NO_NODES
  const index = useMemo(() => buildIndex(nodes), [nodes])
  const complete = snapshot?.complete ?? false
  const isBookFormat = snapshot?.format === 'book'
  const panelCollapsed = layout.closed
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<TreeFilter>('all')
  const [manualExpanded, setManualExpanded] = useState<Set<string>>(() => new Set())
  const collapsed = useMemo(() => new Set(layout.collapsed), [layout.collapsed])
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [scrollTarget, setScrollTarget] = useState<{ key: string } | null>(null)
  const rowElements = useRef(new Map<string, HTMLDivElement>())
  const handledReveal = useRef('')

  const query = search.trim().toLowerCase()
  const matches = useMemo(
    () => matchingKeys(nodes, index, query, filter),
    [nodes, index, query, filter],
  )
  const live = findLive(selected, index)
  const activeKey = live && via ? `ref:${via.key}:${live.id}` : live?.key
  const candidateStateKey =
    live && !via && live.kind === 'screen' && selectedState
      ? `state:${live.key}:${selectedState}`
      : null

  const rows = useMemo(() => {
    const result: TreeRow[] = []

    const addNodes = (
      items: ProductNode[],
      parentKey: string | null,
      level: number,
      heading?: string,
    ): void => {
      const visible = items.filter((node) => !matches || matches.has(node.key))
      visible.forEach((node, position) => {
        const states = node.kind === 'screen' ? (node.screenSpec?.states ?? []) : []
        const hasStates = states.length > 1
        const hasChildNodes =
          (index.children.get(node.key) ?? []).some(
            (child) => !matches || matches.has(child.key),
          ) || visibleReferences(node, index, query).length > 0
        const hasChildren = hasChildNodes || hasStates

        // 在大项目中，功能与多状态画面默认收起（当前选中所属功能/画面除外），点击箭头可随时手动展开。
        const nodeFoldKey = foldKey(node)
        const isActiveBranch =
          live?.key === node.key ||
          (node.kind === 'feature' && live?.featureId === node.id) ||
          via?.key === node.key
        const defaultCollapsed =
          isBookFormat &&
          !isActiveBranch &&
          (node.kind === 'feature' || (node.kind === 'screen' && hasStates))
        const expanded =
          hasChildren &&
          (matches !== null ||
            (defaultCollapsed ? manualExpanded.has(nodeFoldKey) : !collapsed.has(nodeFoldKey)))

        result.push({
          key: node.key,
          node,
          parentKey,
          level,
          hasChildren,
          expanded,
          heading: position === 0 ? heading : undefined,
        })
        if (expanded) {
          if (node.kind === 'screen' && hasStates) {
            for (const st of states) {
              if (query && !st.name.toLowerCase().includes(query) && !nodeMatchesQuery(node, query))
                continue
              result.push({
                key: `state:${node.key}:${st.name}`,
                node,
                parentKey: node.key,
                level: level + 1,
                hasChildren: false,
                expanded: false,
                stateName: st.name,
              })
            }
          } else {
            addChildren(node, level + 1)
          }
        }
      })
    }

    const addReferences = (owner: ProductNode, level: number): void => {
      visibleReferences(owner, index, query).forEach((id, position) => {
        const targets = resolveReferenceTargets(id, index)
        const source = targets.length === 1 ? targets[0] : undefined
        const problem = targets.length > 1 ? '引用冲突' : complete ? '引用缺失' : '引用待核对'
        const refCount = owner.references.length
        result.push({
          key: `ref:${owner.key}:${source?.id ?? id}`,
          node: source ?? owner,
          via: source && owner,
          parentKey: owner.key,
          level,
          hasChildren: false,
          expanded: false,
          heading:
            position === 0
              ? targetsAreScreens(owner, index)
                ? isBookFormat
                  ? `引用画面 ${refCount}`
                  : '引用画面（只读）'
                : '引用内容（只读）'
              : undefined,
          reference: {
            name: source?.name ?? id,
            tag: source ? (source.bindable ? '引用' : '引用待核对') : problem,
            broken: !source?.bindable,
            title: source
              ? `只读引用 · 来源 ${source.path}`
              : `${problem} · ${id} · 点击查看使用方的诊断`,
          },
        })
      })
    }

    const addChildren = (parent: ProductNode, level: number): void => {
      const items = index.children.get(parent.key) ?? []
      if (parent.kind !== 'feature') {
        addNodes(items, parent.key, level)
        addReferences(parent, level)
        return
      }
      if (isBookFormat) {
        result.push({
          key: `overview:${parent.key}`,
          node: parent,
          parentKey: parent.key,
          level,
          hasChildren: false,
          expanded: false,
          isOverviewRow: true,
        })
      }
      const screens = items.filter((item) => item.kind === 'screen')
      const scenes = items.filter((item) => item.kind === 'scene')
      const nested = items.filter((item) => item.kind === 'feature' || item.kind === 'group')
      addNodes(
        screens,
        parent.key,
        level,
        isBookFormat ? `自有画面 ${screens.length}` : `自有画面（${screens.length}）`,
      )
      addNodes(
        scenes,
        parent.key,
        level,
        isBookFormat ? `自有场景 ${scenes.length}` : `自有场景（${scenes.length}）`,
      )
      addReferences(parent, level)
      addNodes(nested, parent.key, level, '下级功能')
    }

    addNodes(index.children.get(null) ?? [], null, 1)
    return result
  }, [
    index,
    matches,
    collapsed,
    manualExpanded,
    query,
    complete,
    isBookFormat,
    live?.key,
    live?.featureId,
    via?.key,
  ])

  // 只有当状态子行确实展开显示在树中时，高亮与滚动才落到状态行；否则落在画面行本身。
  const activeStateKey = useMemo(
    () =>
      candidateStateKey && rows.some((r) => r.key === candidateStateKey) ? candidateStateKey : null,
    [candidateStateKey, rows],
  )

  useEffect(() => {
    if (!selected) {
      handledReveal.current = ''
      return
    }
    const revealKey = activeStateKey ?? activeKey
    const token = `${revealVersion}:${revealKey}`
    if (!live || !revealKey || handledReveal.current === token) return
    handledReveal.current = token
    setFocusKey(revealKey)
    setScrollTarget({ key: revealKey })
    if (revealVersion === 0) return
    const open = new Set(
      (via ? [...ancestorsOf(via, index), via] : [...ancestorsOf(live, index), live]).map(foldKey),
    )
    if (layout.closed || layout.collapsed.some((key) => open.has(key)))
      onLayout?.({ closed: false, collapsed: layout.collapsed.filter((key) => !open.has(key)) })
    if (matches && !matches.has(via?.key ?? live.key)) {
      setSearch('')
      setFilter('all')
    }
  }, [
    selected,
    live,
    via,
    activeKey,
    activeStateKey,
    index,
    matches,
    revealVersion,
    layout,
    onLayout,
  ])

  useEffect(() => {
    if (scrollTarget)
      rowElements.current.get(scrollTarget.key)?.scrollIntoView({ block: 'nearest' })
  }, [scrollTarget])

  const tabKey = rows.some((row) => row.key === focusKey) ? focusKey : rows[0]?.key

  const setExpanded = (node: ProductNode, expanded: boolean): void => {
    const key = foldKey(node)
    setManualExpanded((prev) => {
      const next = new Set(prev)
      if (expanded) next.add(key)
      else next.delete(key)
      return next
    })
    const rest = layout.collapsed.filter((item) => item !== key)
    onLayout?.({ ...layout, collapsed: expanded ? rest : [...rest, key] })
  }

  const focusRow = (key: string | null | undefined): void => {
    if (key) rowElements.current.get(key)?.focus()
  }

  const handleRowActivate = (row: TreeRow): void => {
    if (row.stateName && onSelectState) {
      onSelectState(row.node, row.stateName, row.via)
      return
    }
    onSelect(row.node, row.via)
  }

  const handleKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    row: TreeRow,
    position: number,
  ): void => {
    switch (event.key) {
      case 'ArrowDown':
        focusRow(rows[position + 1]?.key)
        break
      case 'ArrowUp':
        focusRow(rows[position - 1]?.key)
        break
      case 'Home':
        focusRow(rows[0]?.key)
        break
      case 'End':
        focusRow(rows[rows.length - 1]?.key)
        break
      case 'ArrowRight':
        if (row.expanded) focusRow(rows[position + 1]?.key)
        else if (row.hasChildren) setExpanded(row.node, true)
        break
      case 'ArrowLeft':
        if (row.expanded && !matches) setExpanded(row.node, false)
        else focusRow(row.parentKey)
        break
      case 'Enter':
      case ' ':
        handleRowActivate(row)
        break
      default:
        return
    }
    event.preventDefault()
  }

  const collapseAll = (): void => {
    setManualExpanded(new Set())
    const allExpandable = nodes
      .filter(
        (n) => n.kind === 'group' || n.kind === 'feature' || (n.screenSpec?.states.length ?? 0) > 1,
      )
      .map(foldKey)
    onLayout?.({ closed: false, collapsed: [...new Set(allExpandable)] })
  }

  const featureCount = useMemo(() => nodes.filter((n) => n.kind === 'feature').length, [nodes])

  let emptyText = ''
  if (!snapshot) emptyText = notice ? '暂无可显示的资料' : '正在读取产品资料…'
  else if (snapshot.status === 'error' && nodes.length === 0) emptyText = '产品资料读取失败'
  else if (nodes.length === 0) emptyText = '还没有功能资料'
  else if (rows.length === 0) emptyText = '没有匹配的内容'

  return (
    <section className="appdev-tree" aria-label="功能目录">
      <header className="appdev-tree-head">
        <span className="appdev-tree-title" title={projectName}>
          功能目录{projectName && ` · ${projectName}`}
          {isBookFormat && featureCount > 0 ? ` (${featureCount})` : ''}
        </span>
        <div className="appdev-tree-tools">
          {isBookFormat && !panelCollapsed && (
            <button
              type="button"
              className="appdev-icon-button"
              title="全部折叠"
              aria-label="全部折叠"
              onClick={collapseAll}
            >
              <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 6l4-3 4 3M4 10l4 3 4-3" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="appdev-icon-button"
            title="重新扫描"
            aria-label="重新扫描"
            onClick={onRefresh}
          >
            <RefreshIcon />
          </button>
          <button
            type="button"
            className="appdev-collapse-button"
            title={panelCollapsed ? '展开功能目录' : '收起功能目录'}
            aria-expanded={!panelCollapsed}
            onClick={() => onLayout?.({ ...layout, closed: !panelCollapsed })}
          >
            <span
              className={`appdev-chevron${panelCollapsed ? '' : ' is-open'}`}
              aria-hidden="true"
            >
              <svg viewBox="0 0 16 16">
                <path d="m6 4 4 4-4 4" />
              </svg>
            </span>
            {panelCollapsed ? '展开' : '收起'}
          </button>
        </div>
      </header>
      {!panelCollapsed && (
        <div className="appdev-search">
          <input
            type="search"
            value={search}
            placeholder="搜索功能、画面、路径"
            aria-label="搜索功能目录"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search) {
                event.stopPropagation()
                setSearch('')
              }
            }}
          />
          {isBookFormat && (
            <select
              className="appdev-filter-select"
              aria-label="按状态筛选"
              value={filter}
              onChange={(event) => setFilter(event.target.value as TreeFilter)}
            >
              <option value="all">全部</option>
              <option value="undecided">未定</option>
              <option value="confirmed">已定</option>
              <option value="pending">待你定</option>
              <option value="issues">待核对</option>
            </select>
          )}
        </div>
      )}
      {notice && (
        <div className="appdev-tree-notice" role="status">
          {notice}
        </div>
      )}
      {snapshot && !snapshot.complete && nodes.length > 0 && (
        <div className="appdev-tree-notice">扫描不完整，可能有内容未显示</div>
      )}
      {!panelCollapsed && (
        <div className="appdev-tree-scroll">
          {emptyText ? (
            <div className="appdev-tree-empty" role="status">
              {emptyText}
            </div>
          ) : (
            <div role="tree" aria-label="产品功能树">
              {rows.map((row, position) => {
                const { node, reference, stateName, isOverviewRow } = row
                const active = stateName
                  ? row.key === activeStateKey
                  : isOverviewRow
                    ? live?.key === node.key && !via
                    : row.key === activeKey && !activeStateKey
                const indent = 6 + (row.level - 1) * 14
                const wf =
                  !reference && !stateName && !isOverviewRow ? node.featureWorkflow : undefined
                const swf =
                  !reference && !stateName && !isOverviewRow && node.kind === 'screen'
                    ? node.screenWorkflow
                    : undefined

                return (
                  <Fragment key={row.key}>
                    {row.heading && (
                      <div
                        className="appdev-tree-group"
                        aria-hidden="true"
                        style={{ paddingLeft: indent + 4 }}
                      >
                        {row.heading}
                      </div>
                    )}
                    <div
                      ref={(element) => {
                        if (element) rowElements.current.set(row.key, element)
                        else rowElements.current.delete(row.key)
                      }}
                      role="treeitem"
                      aria-level={row.level}
                      aria-selected={active}
                      aria-expanded={row.hasChildren ? row.expanded : undefined}
                      tabIndex={row.key === tabKey ? 0 : -1}
                      className={`appdev-row${active ? ' is-active' : ''}${stateName ? ' is-state-row' : ''}${node.kind === 'group' ? ' is-group-row' : ''}`}
                      style={{ paddingLeft: indent }}
                      title={
                        stateName
                          ? `${node.name} · 状态：${stateName}`
                          : (reference?.title ?? `${KIND_LABEL[node.kind]} · ${node.path}`)
                      }
                      onFocus={() => setFocusKey(row.key)}
                      onClick={() => handleRowActivate(row)}
                      onKeyDown={(event) => handleKeyDown(event, row, position)}
                    >
                      {!stateName && !isOverviewRow && (
                        <span
                          className={`appdev-chevron${row.expanded ? ' is-open' : ''}`}
                          aria-hidden="true"
                          onClick={(event) => {
                            if (!row.hasChildren || matches) return
                            event.stopPropagation()
                            setExpanded(row.node, !row.expanded)
                          }}
                        >
                          {row.hasChildren && (
                            <svg viewBox="0 0 16 16">
                              <path d="m6 4 4 4-4 4" />
                            </svg>
                          )}
                        </span>
                      )}
                      {stateName ? (
                        <span className="appdev-state-dot" aria-hidden="true" />
                      ) : isOverviewRow ? (
                        <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
                          <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
                          <path d="M5 6h6M5 9.5h4" />
                        </svg>
                      ) : reference ? (
                        <span className="appdev-ref-arrow" aria-hidden="true">
                          ↗
                        </span>
                      ) : (
                        <KindIcon kind={node.kind} />
                      )}
                      <span className="appdev-row-name">
                        {stateName
                          ? stateName
                          : isOverviewRow
                            ? '总览'
                            : reference
                              ? reference.name
                              : displayNodeLabel(node)}
                      </span>
                      {reference && (
                        <span className={`appdev-tag${reference.broken ? ' is-error' : ''}`}>
                          {reference.tag}
                        </span>
                      )}
                      {wf && (
                        <span
                          className={`appdev-progress-badge is-${wf.badgeTone}`}
                          title={
                            wf.designDone
                              ? `设计已定 ${wf.confirmed}/${wf.total}，开发完成 ${wf.completed}/${wf.total}`
                              : `设计已定 ${wf.confirmed}/${wf.total}`
                          }
                        >
                          {wf.badgeText}
                        </span>
                      )}
                      {swf && (
                        <span
                          className={`appdev-screen-badge${swf.confirmed ? ' is-done' : swf.hasAlternativeB ? ' is-warn' : ''}`}
                        >
                          {swf.badge}
                        </span>
                      )}
                      {!reference && !stateName && !isOverviewRow && node.issues.length > 0 && (
                        <span className="appdev-row-issue" title={node.issues.join('\n')}>
                          待核对
                        </span>
                      )}
                    </div>
                  </Fragment>
                )
              })}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function Section({
  title,
  count,
  children,
}: {
  title: string
  count?: number
  children: ReactNode
}): ReactElement {
  return (
    <section className="appdev-section">
      <h2>
        {title}
        {count !== undefined && <span>{count}</span>}
      </h2>
      {children}
    </section>
  )
}

function NodeList({
  nodes,
  onSelect,
  showPath = false,
}: {
  nodes: ProductNode[]
  onSelect: (node: ProductNode) => void
  showPath?: boolean
}): ReactElement {
  return (
    <div className="appdev-list">
      {nodes.map((node) => (
        <button
          type="button"
          key={node.key}
          className="appdev-list-row"
          title={node.path}
          onClick={() => onSelect(node)}
        >
          <KindIcon kind={node.kind} />
          <span className="appdev-list-name">{displayNodeLabel(node)}</span>
          <span className={`appdev-list-note${showPath ? ' is-path' : ''}`}>
            {showPath ? node.path : node.oneline || node.description}
          </span>
          {node.featureWorkflow && (
            <span className={`appdev-progress-badge is-${node.featureWorkflow.badgeTone}`}>
              {node.featureWorkflow.badgeText}
            </span>
          )}
          {node.issues.length > 0 && <span className="appdev-row-issue">待核对</span>}
          <span className="appdev-kind">{KIND_LABEL[node.kind]}</span>
        </button>
      ))}
    </div>
  )
}

function IssueList({ issues }: { issues: string[] }): ReactElement {
  return (
    <ul className="appdev-issues">
      {issues.map((issue, position) => (
        <li key={`${position}:${issue}`}>{issue}</li>
      ))}
    </ul>
  )
}

function StationStepper({
  workflow,
  activeStation,
  onChange,
}: {
  workflow?: ProductFeatureWorkflow
  activeStation: StationKey
  onChange: (station: StationKey) => void
}): ReactElement {
  const defineCount =
    workflow && workflow.total > 0 ? `${workflow.confirmed}/${workflow.total}` : ''
  const devCount =
    workflow && workflow.total > 0 && (workflow.designDone || workflow.completed > 0)
      ? `${workflow.completed}/${workflow.total}`
      : ''
  const casesCount =
    workflow && workflow.casesPreConfirmed && !workflow.casesConfirmed
      ? '预确认'
      : workflow && workflow.casesCount > 0
        ? `${workflow.casesCount}`
        : ''
  const items: Array<{
    key: StationKey
    num: string
    label: string
    meta: string
    done: boolean
    locked: boolean
    title: string
  }> = [
    {
      key: 'define',
      num: '①',
      label: '定产品',
      meta: defineCount,
      done: Boolean(workflow?.designDone),
      locked: false,
      title: '确认功能待你定与各画面设计定稿',
    },
    {
      key: 'develop',
      num: '②',
      label: '开发',
      meta: devCount,
      done: Boolean(workflow?.developmentDone),
      locked: false,
      title: '单张/合批派工开发并完成整功能复核',
    },
    {
      key: 'cases',
      num: '③',
      label: '写用例',
      meta: casesCount,
      done: Boolean(workflow?.casesConfirmed),
      locked: Boolean(
        workflow && workflow.confirmed === 0 && !workflow.designDone && workflow.casesCount === 0,
      ),
      title: workflow?.casesPreConfirmed
        ? '已预确认全部用例，② 开发完成后自动通过第 3 站'
        : '六列覆盖表、缺格检查与确认（支持与 ② 开发并行预确认）',
    },
    {
      key: 'iterate',
      num: '④',
      label: '迭代与验收',
      meta: workflow?.finalSigned ? '已签收' : '',
      done: Boolean(workflow?.finalSigned),
      locked: Boolean(workflow && !workflow.casesConfirmed && !workflow.iterateStatus),
      title: workflow?.casesConfirmed
        ? '真机测试、对照走查与本人签收'
        : !workflow?.developmentDone
          ? '需先完成 ② 开发整功能复核与 ③ 用例确认'
          : '需先完成 ③ 用例确认',
    },
  ]

  return (
    <nav className="appdev-stations" aria-label="研发阶段">
      {items.map((item, idx) => (
        <Fragment key={item.key}>
          {idx > 0 && (
            <span className="appdev-station-sep" aria-hidden="true">
              ›
            </span>
          )}
          <button
            type="button"
            title={item.title}
            className={`appdev-station-pill${activeStation === item.key ? ' is-active' : ''}${item.done ? ' is-done' : ''}${item.locked ? ' is-locked' : ''}`}
            onClick={() => onChange(item.key)}
          >
            <span className="appdev-station-num">{item.done ? '✓' : item.num}</span>
            <span>{item.label}</span>
            {item.meta && <em className="appdev-station-meta">{item.meta}</em>}
            {item.locked && (
              <span className="appdev-station-lock" aria-hidden="true">
                🔒
              </span>
            )}
          </button>
        </Fragment>
      ))}
    </nav>
  )
}

function Overview({
  snapshot,
  onSelect,
  onRefresh,
}: {
  snapshot: ProductSnapshot
  onSelect: (node: ProductNode) => void
  onRefresh: () => void
}): ReactElement {
  const { nodes } = snapshot
  const problems = nodes.filter((node) => node.issues.length > 0)
  const isError = snapshot.status === 'error'
  const isEmpty = !isError && nodes.length === 0
  const isBook = snapshot.format === 'book'
  const index = useMemo(() => buildIndex(nodes), [nodes])

  const features = useMemo(() => nodes.filter((n) => n.kind === 'feature'), [nodes])
  const screens = useMemo(() => nodes.filter((n) => n.kind === 'screen'), [nodes])
  const groups = useMemo(() => nodes.filter((n) => n.kind === 'group'), [nodes])
  const scenes = useMemo(() => nodes.filter((n) => n.kind === 'scene'), [nodes])

  const confirmedScreens = screens.filter((s) => s.screenWorkflow?.confirmed).length
  const completedScreens = screens.filter(
    (s) =>
      s.screenWorkflow?.development === '已完成' ||
      s.screenWorkflow?.development === '已完成（原有实现）',
  ).length

  let summary = '从左侧功能目录选择一项，查看产品规格、效果图与各站状态。'
  if (isError) summary = '未能完整读取产品资料。请查看下方诊断，处理后重新扫描。'
  else if (isEmpty)
    summary = '当前工作空间的 product/ 目录中没有找到有效的功能资料。添加资料后，可在这里重新扫描。'

  const topGroups = index.children.get(null) ?? []

  return (
    <>
      <header className="appdev-detail-head">
        <div className="appdev-heading">
          <h1>{isError ? '产品资料读取失败' : isEmpty ? '还没有功能资料' : '产品总览'}</h1>
          <p>{snapshot.productName ? `${snapshot.productName} · ${summary}` : summary}</p>
        </div>
        <RefreshButton onRefresh={onRefresh} />
      </header>

      {nodes.length > 0 && (
        <dl className="appdev-counts">
          <div>
            <dt>分组</dt>
            <dd>{groups.length}</dd>
          </div>
          <div>
            <dt>功能</dt>
            <dd>{features.length}</dd>
          </div>
          <div>
            <dt>画面</dt>
            <dd>{screens.length}</dd>
          </div>
          {isBook ? (
            <>
              <div>
                <dt>已定稿</dt>
                <dd>{confirmedScreens}</dd>
              </div>
              <div>
                <dt>已开发</dt>
                <dd>{completedScreens}</dd>
              </div>
            </>
          ) : (
            <div>
              <dt>场景</dt>
              <dd>{scenes.length}</dd>
            </div>
          )}
        </dl>
      )}

      {isBook && topGroups.length > 0 && (
        <div className="appdev-overview-groups">
          {topGroups.map((group) => {
            const subFeatures = nodes.filter(
              (n) =>
                n.kind === 'feature' &&
                (n.parentKey === group.key ||
                  ancestorsOf(n, index).some((a) => a.key === group.key)),
            )
            if (group.kind === 'feature') {
              return (
                <Section key={group.key} title={displayNodeLabel(group)}>
                  <NodeList nodes={[group]} onSelect={onSelect} />
                </Section>
              )
            }
            return (
              <Section key={group.key} title={displayNodeLabel(group)} count={subFeatures.length}>
                {group.oneline && <p className="appdev-group-oneline">{group.oneline}</p>}
                {subFeatures.length > 0 && <NodeList nodes={subFeatures} onSelect={onSelect} />}
              </Section>
            )
          })}
        </div>
      )}

      {!isBook && (
        <dl className="appdev-meta">
          <div>
            <dt>产品标识</dt>
            <dd className="appdev-mono">{snapshot.productId ?? '未识别'}</dd>
          </div>
          <div>
            <dt>扫描范围</dt>
            <dd>{snapshot.complete ? '已完整扫描' : '扫描不完整，未显示的内容状态未知'}</dd>
          </div>
        </dl>
      )}

      {snapshot.issues.length > 0 && (
        <Section title="产品诊断" count={snapshot.issues.length}>
          <IssueList issues={snapshot.issues} />
        </Section>
      )}
      {problems.length > 0 && (
        <Section title="待核对的内容" count={problems.length}>
          <NodeList nodes={problems} onSelect={onSelect} showPath />
        </Section>
      )}
    </>
  )
}

function ScreenWorkbench({
  node,
  via,
  feature,
  siblingScreens,
  mockupOrigin,
  selectedState,
  actionBusy,
  actionFeedback,
  onSelect,
  onSelectState,
  onDefineAction,
  onDevelopAction,
  onOpenDevelopStation,
  onClearFeedback,
  onReveal,
  onRefresh,
  isLive,
}: {
  node: ProductNode
  via: ProductNode | null
  feature: ProductNode | undefined
  siblingScreens: ProductNode[]
  mockupOrigin?: string
  selectedState: string | null
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  onSelect: (node: ProductNode, via?: ProductNode) => void
  onSelectState?: (node: ProductNode, stateName: string, via?: ProductNode) => void
  onDefineAction?: AppDevelopmentViewProps['onDefineAction']
  onDevelopAction?: AppDevelopmentViewProps['onDevelopAction']
  onOpenDevelopStation?: () => void
  onClearFeedback?: () => void
  onReveal: (node: ProductNode) => void
  onRefresh: () => void
  isLive: boolean
}): ReactElement {
  const [variant, setVariant] = useState<'a' | 'b'>('a')
  const [reportedStates, setReportedStates] = useState<string[]>([])
  const [localState, setLocalState] = useState<string>(
    selectedState ?? node.screenSpec?.states[0]?.name ?? '',
  )
  const [redrawOpen, setRedrawOpen] = useState(false)
  const [redrawNote, setRedrawNote] = useState('')
  const [pendingPick, setPendingPick] = useState<'a' | 'b' | null>(null)
  const [dispatchPreviewOpen, setDispatchPreviewOpen] = useState(false)
  const [dispatchRequestId, setDispatchRequestId] = useState<string>('')

  useEffect(() => {
    setVariant('a')
    setReportedStates([])
    setRedrawOpen(false)
    setRedrawNote('')
    setPendingPick(null)
    setDispatchPreviewOpen(false)
    setDispatchRequestId('')
  }, [node.key])

  useEffect(() => {
    const spec = variant === 'b' && node.alternativeSpec ? node.alternativeSpec : node.screenSpec
    const available = [...new Set([...(spec?.states.map((s) => s.name) ?? []), ...reportedStates])]
    if (selectedState && (available.length === 0 || available.includes(selectedState))) {
      setLocalState(selectedState)
    } else if (available.length > 0 && !available.includes(localState)) {
      setLocalState(available[0])
    } else if (available.length === 0 && !selectedState) {
      setLocalState('')
    }
  }, [node.key, selectedState, variant, node.screenSpec, node.alternativeSpec, reportedStates])

  const spec = variant === 'b' && node.alternativeSpec ? node.alternativeSpec : node.screenSpec
  const states = spec?.states ?? []
  const effectiveStateName = localState || reportedStates[0] || states[0]?.name || ''
  const currentStateObj = states.find((s) => s.name === effectiveStateName) ?? states[0]

  const currentIdx = siblingScreens.findIndex((s) => s.key === node.key)
  const prevScreen = currentIdx > 0 ? siblingScreens[currentIdx - 1] : null
  const nextScreen =
    currentIdx >= 0 && currentIdx < siblingScreens.length - 1
      ? siblingScreens[currentIdx + 1]
      : null

  const swf = node.screenWorkflow
  const hasB = Boolean(swf?.hasAlternativeB || node.alternativeMockupPath || node.alternativeSpec)
  const canMutateOwn = Boolean(
    isLive && !via && feature && node.id && node.bindable && onDefineAction,
  )
  const nextUndecidedScreen = useMemo(
    () =>
      siblingScreens.find(
        (s) => s.key !== node.key && s.screenWorkflow && !s.screenWorkflow.confirmed,
      ) ?? null,
    [siblingScreens, node.key],
  )
  const hasRichSpec = Boolean(
    node.mockupPath ||
    node.alternativeMockupPath ||
    (spec && (spec.happen.length > 0 || spec.look.length > 0 || spec.states.length > 0)),
  )

  const handleStateChange = (nextName: string): void => {
    setLocalState(nextName)
    onSelectState?.(node, nextName, via ?? undefined)
  }

  const handleConfirm = async (): Promise<void> => {
    if (!canMutateOwn || !feature || !node.id || !swf?.digest) return
    await onDefineAction?.({
      action: 'confirm',
      featurePath: feature.path,
      screenId: node.id,
      expectedDigest: swf.digest,
    })
  }

  const handleWithdraw = async (): Promise<void> => {
    if (!canMutateOwn || !feature || !node.id) return
    await onDefineAction?.({
      action: 'withdraw',
      featurePath: feature.path,
      screenId: node.id,
      ...(swf?.digest ? { expectedDigest: swf.digest } : {}),
    })
  }

  const handlePick = async (side: 'a' | 'b'): Promise<void> => {
    if (!canMutateOwn || !feature || !node.id || actionBusy) return
    const res = await onDefineAction?.({
      action: 'pick',
      featurePath: feature.path,
      screenId: node.id,
      side,
    })
    if (res?.ok) {
      setPendingPick(null)
      setVariant('a')
    }
  }

  const handleRedrawSubmit = async (): Promise<void> => {
    if (!canMutateOwn || !feature || !node.id) return
    const res = await onDefineAction?.({
      action: 'redraw',
      featurePath: feature.path,
      screenId: node.id,
      ...(redrawNote.trim() ? { note: redrawNote.trim() } : {}),
    })
    if (res?.ok) {
      setRedrawOpen(false)
      setRedrawNote('')
    }
  }

  const openSingleDispatchPreview = (): void => {
    if (!dispatchPreviewOpen) {
      const nextId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      setDispatchRequestId(nextId)
      setRedrawOpen(false)
    }
    setDispatchPreviewOpen((v) => !v)
  }

  const handleSingleDispatchConfirm = async (): Promise<void> => {
    if (!canMutateOwn || !feature || !node.id || !swf?.digest || !onDevelopAction) return
    const reqId =
      dispatchRequestId ||
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req-${Date.now()}`)
    const res = await onDevelopAction({
      action: 'enqueue',
      featurePath: feature.path,
      screens: { [node.id]: swf.digest },
      requestId: reqId,
    })
    if (res?.ok) {
      setDispatchPreviewOpen(false)
      setDispatchRequestId('')
    }
  }

  return (
    <div className="appdev-screen-workbench">
      {isLive && via && (
        <div className="appdev-banner">
          只读引用，由「{feature?.name ?? '来源功能'}」维护，此处不能修改。{' '}
          <button type="button" className="appdev-link" onClick={() => onSelect(node)}>
            去来源查看
          </button>
        </div>
      )}

      <div className="appdev-screen-head">
        <div className="appdev-screen-title-group">
          <h1>{displayNodeLabel(node)}</h1>
          {swf && (
            <>
              <span
                className={`appdev-status-pill${swf.confirmed ? ' is-done' : swf.hasAlternativeB ? ' is-warn' : ''}`}
              >
                {swf.design}
              </span>
              <span className="appdev-status-pill is-muted">开发：{swf.development}</span>
            </>
          )}
          {spec?.by && <span className="appdev-status-pill is-muted">作者：{spec.by}</span>}
          {swf?.lastRedraw && (
            <span
              className="appdev-status-pill is-muted"
              title={swf.lastRedraw.note || `重画批次 ${swf.lastRedraw.turnId}`}
            >
              最近重画：{swf.lastRedraw.state}
            </span>
          )}
        </div>
        <div className="appdev-actions">
          {siblingScreens.length > 1 && !via && (
            <div className="appdev-pager">
              <button
                type="button"
                className="appdev-button"
                disabled={!prevScreen}
                onClick={() => prevScreen && onSelect(prevScreen)}
              >
                ‹ 上一个
              </button>
              <button
                type="button"
                className="appdev-button"
                disabled={!nextScreen}
                onClick={() => nextScreen && onSelect(nextScreen)}
              >
                下一个 ›
              </button>
            </div>
          )}
          {canMutateOwn && swf && (
            <>
              {swf.confirmed ? (
                <button
                  type="button"
                  className="appdev-button"
                  disabled={actionBusy || Boolean(swf.busy)}
                  title={swf.busy ? '先停下本画面的开发任务' : '撤回本画面的设计定稿'}
                  onClick={() => void handleWithdraw()}
                >
                  撤回确认
                </button>
              ) : (
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy || Boolean(swf.confirmReason) || !swf.digest}
                  title={swf.confirmReason || '确认当前画面设计已定稿'}
                  onClick={() => void handleConfirm()}
                >
                  确认设计
                </button>
              )}
              {onDevelopAction && (
                <button
                  type="button"
                  className={`appdev-button${dispatchPreviewOpen ? ' is-active' : ''}`}
                  disabled={actionBusy || Boolean(swf.startReason) || !swf.digest}
                  title={swf.startReason || '预览范围并派发当前画面的开发任务'}
                  onClick={openSingleDispatchPreview}
                >
                  {swf.development === '需重开发' ? '重新开发' : '开始开发'}
                </button>
              )}
              <button
                type="button"
                className={`appdev-button${redrawOpen ? ' is-active' : ''}`}
                disabled={actionBusy || Boolean(swf.busy)}
                title={swf.busy ? '先停下本画面的开发任务' : '登记重画并在右侧对话生成重画指令'}
                onClick={() => {
                  setDispatchPreviewOpen(false)
                  setRedrawOpen((v) => !v)
                }}
              >
                重画
              </button>
            </>
          )}
          {isLive && (
            <button type="button" className="appdev-button" onClick={() => onReveal(node)}>
              <KindIcon kind="group" />
              定位文件
            </button>
          )}
          <RefreshButton onRefresh={onRefresh} />
        </div>
      </div>

      {actionFeedback && (
        <div
          className={`appdev-feedback${actionFeedback.tone === 'error' ? ' is-error' : ' is-ok'}`}
          role="status"
        >
          <span>{actionFeedback.text}</span>
          <div className="appdev-feedback-actions">
            {actionFeedback.action === 'confirm' && nextUndecidedScreen && (
              <button
                type="button"
                className="appdev-link"
                onClick={() => onSelect(nextUndecidedScreen)}
              >
                下一张未定：{nextUndecidedScreen.name} →
              </button>
            )}
            {actionFeedback.action === 'enqueue' && onOpenDevelopStation && (
              <button type="button" className="appdev-link" onClick={onOpenDevelopStation}>
                查看 ② 开发批次 →
              </button>
            )}
            {onClearFeedback && (
              <button type="button" className="appdev-link" onClick={onClearFeedback}>
                知道了
              </button>
            )}
          </div>
        </div>
      )}

      {swf?.detail && (swf.development === '执行失败' || swf.development === '需你定') && (
        <div className="appdev-banner is-error" role="status">
          <span>
            开发批次（{swf.development}）：{swf.detail}
          </span>
          {onOpenDevelopStation && (
            <>
              {' '}
              <button type="button" className="appdev-link" onClick={onOpenDevelopStation}>
                去 ② 开发查看或重试 →
              </button>
            </>
          )}
        </div>
      )}

      {canMutateOwn && hasB && (
        <div className="appdev-pick-bar" role="region" aria-label="方案 A/B 挑选">
          <div className="appdev-pick-copy">
            <strong>当前存在备选方案 B</strong>
            <span>
              请先切换预览方案 A 与方案 B，再决定采用哪一套；另一套会自动归档至{' '}
              <code>runs/1-define/history/</code>。
            </span>
          </div>
          <div className="appdev-pick-actions">
            {pendingPick ? (
              <>
                <span className="appdev-pick-confirm-text">
                  确认采用方案 {pendingPick.toUpperCase()}（另一套将归档）？
                </span>
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy}
                  onClick={() => void handlePick(pendingPick)}
                >
                  确认采用方案 {pendingPick.toUpperCase()}
                </button>
                <button
                  type="button"
                  className="appdev-button"
                  disabled={actionBusy}
                  onClick={() => setPendingPick(null)}
                >
                  取消
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="appdev-button"
                  disabled={actionBusy || Boolean(swf?.busy)}
                  onClick={() => setPendingPick('a')}
                >
                  采用方案 A
                </button>
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy || Boolean(swf?.busy)}
                  onClick={() => setPendingPick('b')}
                >
                  采用方案 B
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {canMutateOwn && dispatchPreviewOpen && swf && feature && (
        <div className="appdev-dispatch-box" role="region" aria-label="单张派工预览">
          <div className="appdev-redraw-head">
            <strong>单张派工预览 · {node.name}</strong>
            <span>
              将冻结当前定稿摘要（<code>{swf.digest?.slice(0, 10)}</code>）写入{' '}
              <code>runs/2-develop/screens.json</code>，并生成右侧 Agent 开发指令。
            </span>
          </div>
          <div className="appdev-dispatch-meta">
            <span>纳入画面：{node.name}</span>
            {feature.references.length > 0 && (
              <span>跳过只读引用：{feature.references.join('、')}</span>
            )}
          </div>
          <div className="appdev-pick-actions">
            <button
              type="button"
              className="appdev-button is-primary"
              disabled={actionBusy || Boolean(swf.startReason)}
              onClick={() => void handleSingleDispatchConfirm()}
            >
              确认派工并填入右侧对话
            </button>
            {onOpenDevelopStation && siblingScreens.length > 1 && (
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy}
                onClick={() => {
                  setDispatchPreviewOpen(false)
                  onOpenDevelopStation()
                }}
              >
                去 ② 开发合批选择
              </button>
            )}
            <button
              type="button"
              className="appdev-button"
              disabled={actionBusy}
              onClick={() => setDispatchPreviewOpen(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {canMutateOwn && redrawOpen && (
        <div className="appdev-redraw-box" role="region" aria-label="发起重画">
          <div className="appdev-redraw-head">
            <strong>发起重画 · {node.name}</strong>
            <span>将记录到 runs/1-define/redraw.json，并把重画指令填入右侧 Agent 对话框。</span>
          </div>
          <div className="appdev-redraw-form">
            <input
              type="text"
              value={redrawNote}
              placeholder="输入本次重画要求（可选，例如：调大底部按钮触控区、保留现有 9 个状态）"
              aria-label="重画要求"
              onChange={(e) => setRedrawNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !actionBusy) void handleRedrawSubmit()
                else if (e.key === 'Escape') setRedrawOpen(false)
              }}
            />
            <button
              type="button"
              className="appdev-button is-primary"
              disabled={actionBusy}
              onClick={() => void handleRedrawSubmit()}
            >
              登记并填入右侧对话
            </button>
            <button
              type="button"
              className="appdev-button"
              disabled={actionBusy}
              onClick={() => setRedrawOpen(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {hasRichSpec ? (
        <div className="appdev-split">
          <div className="appdev-split-left">
            <MockupViewer
              mockupOrigin={mockupOrigin}
              mockupPath={node.mockupPath}
              alternativeMockupPath={node.alternativeMockupPath}
              hasAlternativeB={hasB}
              states={states}
              activeState={effectiveStateName}
              onStateChange={handleStateChange}
              onReportedStates={setReportedStates}
              variant={variant}
              onVariantChange={
                node.alternativeMockupPath || node.alternativeSpec ? setVariant : undefined
              }
              screenName={node.name}
            />
          </div>

          <div className="appdev-split-right">
            {currentStateObj && (
              <div className="appdev-current-state-card">
                <div className="appdev-current-state-title">当前状态 · {currentStateObj.name}</div>
                {currentStateObj.desc ? (
                  <p>{currentStateObj.desc}</p>
                ) : (
                  <p className="is-muted">此状态暂无文字说明。</p>
                )}
              </div>
            )}

            {spec && spec.happen.length > 0 && (
              <section className="appdev-spec-block">
                <h2>会发生什么</h2>
                <ul className="appdev-spec-list">
                  {spec.happen.map((item, idx) => (
                    <li key={item.id ?? idx}>
                      <span>{item.text}</span>
                      {item.isNew && <em className="appdev-new-pill">新</em>}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {spec && spec.look.length > 0 && (
              <section className="appdev-spec-block">
                <h2>看起来怎样</h2>
                <ul className="appdev-spec-list">
                  {spec.look.map((item, idx) => (
                    <li key={item.id ?? idx}>
                      <span>{item.text}</span>
                      {item.isNew && <em className="appdev-new-pill">新</em>}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {spec?.steps && spec.steps.length > 0 && (
              <details className="appdev-routes-details">
                <summary>交互路线（{spec.steps.length} 条）</summary>
                <div className="appdev-routes-list">
                  {spec.steps.map((route) => (
                    <div key={route.id} className="appdev-route-card">
                      <div className="appdev-route-title">
                        <strong>{route.title}</strong>
                        {route.kind && <span className="appdev-tag">{route.kind}</span>}
                      </div>
                      <ol className="appdev-route-steps">
                        {route.items.map((step) => (
                          <li key={step.id}>
                            <button
                              type="button"
                              className="appdev-route-step-btn"
                              onClick={() => step.state && handleStateChange(step.state)}
                            >
                              {step.state && <em>[{step.state}]</em>}
                              <span>{step.caption || step.action || step.id}</span>
                            </button>
                            {step.expect && <p>{step.expect}</p>}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </div>
      ) : (
        <Section title="资料摘要">
          <p className={`appdev-description${node.description ? '' : ' is-muted'}`}>
            {node.description || '资料中没有填写摘要。'}
          </p>
          <dl className="appdev-meta">
            <div>
              <dt>对象标识</dt>
              <dd className="appdev-mono">{node.id ?? '未登记'}</dd>
            </div>
            <div>
              <dt>文件路径</dt>
              <dd className="appdev-mono">{node.path}</dd>
            </div>
          </dl>
        </Section>
      )}
    </div>
  )
}

function NodeDetail({
  node,
  via,
  isLive,
  snapshot,
  mockupOrigin,
  selectedState,
  actionBusy,
  actionFeedback,
  casesReloadToken,
  index,
  onSelect,
  onSelectState,
  onDefineAction,
  onDevelopAction,
  onReadCases,
  onCasesAction,
  onReadIterate,
  onIterateAction,
  onClearFeedback,
  onRefresh,
  onReveal,
  onOverview,
}: {
  node: ProductNode
  via: ProductNode | null
  isLive: boolean
  snapshot: ProductSnapshot
  mockupOrigin?: string
  selectedState: string | null
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  casesReloadToken?: number
  index: ProductIndex
  onSelect: (node: ProductNode, via?: ProductNode) => void
  onSelectState?: (node: ProductNode, stateName: string, via?: ProductNode) => void
  onDefineAction?: AppDevelopmentViewProps['onDefineAction']
  onDevelopAction?: AppDevelopmentViewProps['onDevelopAction']
  onReadCases?: AppDevelopmentViewProps['onReadCases']
  onCasesAction?: AppDevelopmentViewProps['onCasesAction']
  onReadIterate?: AppDevelopmentViewProps['onReadIterate']
  onIterateAction?: AppDevelopmentViewProps['onIterateAction']
  onClearFeedback?: () => void
  onRefresh: () => void
  onReveal: (node: ProductNode) => void
  onOverview: () => void
}): ReactElement {
  const [station, setStation] = useState<StationKey>('define')

  const parents = isLive ? ancestorsOf(node, index) : []
  const crumbs = isLive && via ? [...ancestorsOf(via, index), via] : parents
  const children = isLive ? (index.children.get(node.key) ?? []) : []
  const ownerFeature =
    node.kind === 'feature'
      ? node
      : ((via?.kind === 'feature' ? via : undefined) ??
        [...parents].reverse().find((parent) => parent.kind === 'feature'))
  const ownerFeatureKey = ownerFeature?.key ?? node.key

  useEffect(() => {
    setStation('define')
  }, [ownerFeatureKey])
  const sourceFeature = [...parents].reverse().find((parent) => parent.kind === 'feature')
  const featureScreens = ownerFeature
    ? (index.children.get(ownerFeature.key) ?? []).filter((c) => c.kind === 'screen')
    : []

  const sameId = node.id ? (index.byId.get(node.id) ?? []) : []
  const otherPlaces =
    isLive && node.bindable ? [] : sameId.filter((item) => !isLive || item.key !== node.key)
  const references = isLive ? [...new Set(node.references)] : []
  const usedBy =
    isLive && node.id && (sameId.length === 1 || snapshot.format === 'book')
      ? snapshot.nodes.filter((item) => {
          if (item.key === node.key) return false
          const scoped = node.featureId ? `${node.featureId}/${node.id}` : null
          return (
            item.references.includes(node.id!) ||
            (scoped !== null && item.references.includes(scoped))
          )
        })
      : []
  const isDirectory = node.kind === 'group' || node.kind === 'feature'
  const showStations = Boolean(
    ownerFeature && (snapshot.format === 'book' || ownerFeature.featureWorkflow),
  )

  let staleText = ''
  if (!isLive) {
    if (index.byKey.has(node.key))
      staleText = '原路径现在是另一个对象，下方保留的是之前读取的资料。'
    else if (snapshot.complete)
      staleText = '最近一次扫描未在原路径找到此对象，下方保留的是之前读取的资料。'
    else staleText = '扫描不完整，暂时无法确认此对象是否仍然存在，下方保留的是之前读取的资料。'
  }

  return (
    <>
      <div className="appdev-objectbar">
        <button type="button" className="appdev-button" onClick={onOverview}>
          总览
        </button>
        <nav className="appdev-breadcrumb" aria-label="对象位置">
          {crumbs.map((parent) => (
            <span key={parent.key}>
              <button type="button" onClick={() => onSelect(parent)}>
                {displayNodeLabel(parent)}
              </button>
              <i aria-hidden="true">/</i>
            </span>
          ))}
          <span aria-current="page">{displayNodeLabel(node)}</span>
        </nav>
        {showStations && ownerFeature && (
          <StationStepper
            workflow={ownerFeature.featureWorkflow}
            activeStation={station}
            onChange={(next) => {
              setStation(next)
              onClearFeedback?.()
            }}
          />
        )}
        {!showStations && node.kind !== 'group' && (
          <span className="appdev-round">
            <span>轮次</span>
            <strong>{node.roundId ?? '未分轮'}</strong>
          </span>
        )}
      </div>

      {staleText && (
        <div className="appdev-banner is-error" role="status">
          {staleText}
        </div>
      )}
      {isLive && !node.bindable && (
        <div className="appdev-banner">此对象的身份或轮次尚不能可靠确认，目前仅供查看。</div>
      )}
      {node.issues.length > 0 && (
        <Section title="诊断" count={node.issues.length}>
          <IssueList issues={node.issues} />
        </Section>
      )}
      {otherPlaces.length > 0 && (
        <Section
          title={isLive ? '相同标识的其他位置' : '此标识当前出现的位置'}
          count={otherPlaces.length}
        >
          <NodeList nodes={otherPlaces} onSelect={onSelect} showPath />
        </Section>
      )}

      {showStations && ownerFeature && station === 'develop' ? (
        <DevelopStationView
          key={ownerFeature.key}
          feature={ownerFeature}
          screens={featureScreens}
          actionBusy={actionBusy}
          actionFeedback={actionFeedback}
          onDevelopAction={isLive && ownerFeature.bindable ? onDevelopAction : undefined}
          onClearFeedback={onClearFeedback}
          onOpenScreen={(screen) => {
            setStation('define')
            onClearFeedback?.()
            onSelect(screen)
          }}
        />
      ) : showStations && ownerFeature && station === 'cases' ? (
        <CasesStationView
          key={ownerFeature.key}
          feature={ownerFeature}
          screens={featureScreens}
          reloadToken={casesReloadToken ?? 0}
          actionBusy={actionBusy}
          actionFeedback={actionFeedback}
          onReadCases={isLive ? onReadCases : undefined}
          onCasesAction={isLive && ownerFeature.bindable ? onCasesAction : undefined}
          onClearFeedback={onClearFeedback}
          onOpenScreen={(screen) => {
            setStation('define')
            onClearFeedback?.()
            onSelect(screen)
          }}
        />
      ) : showStations && ownerFeature && station === 'iterate' ? (
        <IterateStationView
          key={ownerFeature.key}
          feature={ownerFeature}
          screens={featureScreens}
          reloadToken={casesReloadToken ?? 0}
          actionBusy={actionBusy}
          actionFeedback={actionFeedback}
          onReadIterate={isLive ? onReadIterate : undefined}
          onIterateAction={isLive && ownerFeature.bindable ? onIterateAction : undefined}
          onClearFeedback={onClearFeedback}
          onOpenScreen={(screen) => {
            setStation('define')
            onClearFeedback?.()
            onSelect(screen)
          }}
          onOpenStation={(next) => {
            onClearFeedback?.()
            setStation(next)
          }}
        />
      ) : node.kind === 'screen' ? (
        <ScreenWorkbench
          node={node}
          via={via}
          feature={sourceFeature}
          siblingScreens={featureScreens}
          mockupOrigin={mockupOrigin}
          selectedState={selectedState}
          actionBusy={actionBusy}
          actionFeedback={actionFeedback}
          onSelect={onSelect}
          onSelectState={onSelectState}
          onDefineAction={onDefineAction}
          onDevelopAction={onDevelopAction}
          onOpenDevelopStation={
            showStations
              ? () => {
                  onClearFeedback?.()
                  setStation('develop')
                }
              : undefined
          }
          onClearFeedback={onClearFeedback}
          onReveal={onReveal}
          onRefresh={onRefresh}
          isLive={isLive}
        />
      ) : (
        <>
          {actionFeedback && (
            <div
              className={`appdev-feedback${actionFeedback.tone === 'error' ? ' is-error' : ' is-ok'}`}
              role="status"
            >
              <span>{actionFeedback.text}</span>
              {onClearFeedback && (
                <button type="button" className="appdev-link" onClick={onClearFeedback}>
                  知道了
                </button>
              )}
            </div>
          )}

          {isLive && via && (
            <div className="appdev-banner">
              只读引用，由「{sourceFeature?.name ?? '来源功能'}」维护，此处不能修改。{' '}
              <button type="button" className="appdev-link" onClick={() => onSelect(node)}>
                去来源查看
              </button>
            </div>
          )}
          <header className="appdev-detail-head">
            <div className="appdev-heading">
              <h1>
                {displayNodeLabel(node)}
                <span className="appdev-kind">{KIND_LABEL[node.kind]}</span>
                {node.featureWorkflow && (
                  <span className={`appdev-progress-badge is-${node.featureWorkflow.badgeTone}`}>
                    {node.featureWorkflow.badgeText}
                  </span>
                )}
              </h1>
              {node.oneline && <p>{node.oneline}</p>}
              <code className="appdev-path">{node.path}</code>
            </div>
            <div className="appdev-actions">
              {isLive && (
                <button type="button" className="appdev-button" onClick={() => onReveal(node)}>
                  <KindIcon kind="group" />
                  {isDirectory ? '定位目录' : '定位文件'}
                </button>
              )}
              <RefreshButton onRefresh={onRefresh} />
            </div>
          </header>

          {node.tags && node.tags.length > 0 && (
            <div className="appdev-tag-row">
              {node.form && <span className="appdev-tag">{node.form}</span>}
              {node.tags.map((tag) => (
                <span key={tag} className="appdev-tag">
                  {tag}
                </span>
              ))}
            </div>
          )}

          {node.role ? (
            <Section title="功能定位">
              <p className="appdev-description">{node.role}</p>
            </Section>
          ) : (
            <Section title="资料摘要">
              <p className={`appdev-description${node.description ? '' : ' is-muted'}`}>
                {node.description || '资料中没有填写摘要。'}
              </p>
              <dl className="appdev-meta">
                <div>
                  <dt>对象标识</dt>
                  <dd className="appdev-mono">{node.id ?? '未登记'}</dd>
                </div>
                {sourceFeature && (
                  <div>
                    <dt>所属功能</dt>
                    <dd>
                      <button
                        type="button"
                        className="appdev-link"
                        onClick={() => onSelect(sourceFeature)}
                      >
                        {sourceFeature.name}
                      </button>
                    </dd>
                  </div>
                )}
                {!via && usedBy.length > 0 && (
                  <div>
                    <dt>来源</dt>
                    <dd>在此处维护，使用方只读引用</dd>
                  </div>
                )}
              </dl>
            </Section>
          )}

          {node.kind === 'feature' && featureScreens.length > 0 && (
            <Section title="自有画面" count={featureScreens.length}>
              <div className="appdev-screen-cards">
                {featureScreens.map((screen) => {
                  const swf = screen.screenWorkflow
                  const stCount = screen.screenSpec?.states.length ?? 0
                  return (
                    <button
                      type="button"
                      key={screen.key}
                      className="appdev-screen-card"
                      onClick={() => onSelect(screen)}
                    >
                      <div className="appdev-screen-card-head">
                        <strong>{displayNodeLabel(screen)}</strong>
                        {swf && (
                          <span className={`appdev-screen-badge${swf.confirmed ? ' is-done' : ''}`}>
                            {swf.badge}
                          </span>
                        )}
                      </div>
                      <div className="appdev-screen-card-meta">
                        <span>{stCount > 0 ? `${stCount} 个状态` : '单状态'}</span>
                        <span>{screen.mockupPath ? '有效果图' : '仅文字说明'}</span>
                        {screen.alternativeMockupPath && <span>含方案 B</span>}
                      </div>
                    </button>
                  )
                })}
              </div>
            </Section>
          )}

          {node.principles && node.principles.length > 0 && (
            <Section title="设计原则" count={node.principles.length}>
              <ul className="appdev-principle-list">
                {node.principles.map((p, idx) => (
                  <li key={idx}>
                    <strong>{p.name}</strong>
                    <span>{p.says}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {node.kind === 'feature' && node.askItems && node.askItems.length > 0 ? (
            <Section title="待你定" count={node.askItems.length}>
              <div className="appdev-ask-list">
                {node.askItems.map((ask) => {
                  const canAnswerAsk = Boolean(isLive && !via && node.bindable && onDefineAction)
                  const choices = ask.options.length > 0 ? ask.options : ['确认采纳']
                  return (
                    <div
                      key={ask.index}
                      className={`appdev-ask-card${ask.chosen ? ' is-resolved' : ''}`}
                    >
                      <div className="appdev-ask-head">
                        <strong>
                          {ask.index + 1}. {ask.text}
                        </strong>
                        <span
                          className={`appdev-screen-badge${ask.chosen ? ' is-done' : ' is-warn'}`}
                        >
                          {ask.chosen ? `✓ 已选：${ask.chosen}` : '待决定'}
                        </span>
                      </div>
                      {ask.suggest && <p className="appdev-ask-suggest">推荐方案：{ask.suggest}</p>}
                      {canAnswerAsk && (
                        <div className="appdev-ask-actions">
                          {choices.map((opt) => (
                            <button
                              type="button"
                              key={opt}
                              className={`appdev-button appdev-btn-xs${ask.chosen === opt ? ' is-primary' : ''}`}
                              disabled={actionBusy}
                              onClick={() =>
                                void onDefineAction?.({
                                  action: 'answerAsk',
                                  featurePath: node.path,
                                  askIndex: ask.index,
                                  choice: opt,
                                })
                              }
                            >
                              {opt}
                            </button>
                          ))}
                          {ask.chosen && (
                            <button
                              type="button"
                              className="appdev-button appdev-btn-xs"
                              disabled={actionBusy}
                              onClick={() =>
                                void onDefineAction?.({
                                  action: 'answerAsk',
                                  featurePath: node.path,
                                  askIndex: ask.index,
                                  choice: '',
                                })
                              }
                            >
                              撤回选择
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </Section>
          ) : (
            node.asks &&
            node.asks.length > 0 && (
              <Section title="待你定" count={node.asks.length}>
                <ul className="appdev-spec-list">
                  {node.asks.map((ask, idx) => (
                    <li key={idx}>{ask}</li>
                  ))}
                </ul>
              </Section>
            )
          )}

          {node.nodeIssues && node.nodeIssues.length > 0 && (
            <Section title="已知问题" count={node.nodeIssues.length}>
              <ul className="appdev-spec-list">
                {node.nodeIssues.map((item, idx) => (
                  <li key={idx}>
                    <span>{item.text}</span>
                    {item.at && <code className="appdev-issue-at">{item.at}</code>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {[
            { title: '分组', kind: 'group' as const },
            { title: node.kind === 'feature' ? '子功能' : '功能', kind: 'feature' as const },
            ...(node.kind === 'feature' ? [] : [{ title: '画面', kind: 'screen' as const }]),
            { title: '场景', kind: 'scene' as const },
          ].map(({ title, kind }) => {
            const items = children.filter((child) => child.kind === kind)
            return items.length > 0 ? (
              <Section key={kind} title={title} count={items.length}>
                <NodeList nodes={items} onSelect={onSelect} />
              </Section>
            ) : null
          })}

          {isLive && isDirectory && children.length === 0 && (
            <p className="appdev-none">
              {node.kind === 'feature'
                ? '此功能下没有读到画面、场景或子功能。'
                : '此分组下没有读到功能。'}
            </p>
          )}

          {references.length > 0 && (
            <Section title="引用" count={references.length}>
              {references.map((id) => {
                const targets = resolveReferenceTargets(id, index)
                return (
                  <div key={id} className="appdev-reference">
                    {targets.length !== 1 && (
                      <div className="appdev-reference-issue">
                        <code>{id}</code>
                        <span>
                          {targets.length > 1
                            ? '标识重复，无法确定引用目标'
                            : snapshot.complete
                              ? '引用目标不存在'
                              : '引用目标未扫描到，状态未知'}
                        </span>
                      </div>
                    )}
                    {targets.length > 0 && (
                      <NodeList
                        nodes={targets}
                        onSelect={(target) =>
                          onSelect(target, targets.length === 1 ? node : undefined)
                        }
                        showPath
                      />
                    )}
                  </div>
                )
              })}
            </Section>
          )}

          {usedBy.length > 0 && (
            <Section title="被引用于" count={usedBy.length}>
              <NodeList nodes={usedBy} onSelect={onSelect} showPath />
            </Section>
          )}
        </>
      )}
    </>
  )
}

export function AppDevelopmentDetail({
  snapshot,
  mockupOrigin,
  selected,
  selectedState,
  via,
  notice,
  checking,
  actionBusy,
  actionFeedback,
  casesReloadToken,
  onSelect,
  onSelectState,
  onDefineAction,
  onDevelopAction,
  onReadCases,
  onCasesAction,
  onReadIterate,
  onIterateAction,
  onClearFeedback,
  onRefresh,
  onReveal,
  onOverview,
}: AppDevelopmentViewProps): ReactElement {
  const nodes = snapshot?.nodes ?? NO_NODES
  const index = useMemo(() => buildIndex(nodes), [nodes])
  const live = findLive(selected, index)
  const shown = live ?? selected
  const scroller = useRef<HTMLElement>(null)

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [selected?.key])

  return (
    <main ref={scroller} className="appdev-detail" aria-label="App 开发详情">
      <div className="appdev-detail-inner">
        {notice && (
          <div className="appdev-banner" role="status">
            {notice}
          </div>
        )}
        {!snapshot ? (
          <div className="appdev-loading" role="status">
            {!notice && <span className="appdev-spinner" aria-hidden="true" />}
            <span>{notice ? '暂无可显示的产品资料' : '正在读取产品资料…'}</span>
            {notice && <RefreshButton onRefresh={onRefresh} />}
          </div>
        ) : shown ? (
          <>
            {snapshot.status === 'error' && (
              <div className="appdev-banner is-error">
                产品资料读取失败
                {snapshot.issues.length > 0 ? `：${snapshot.issues.join('；')}` : '，请重新扫描。'}
              </div>
            )}
            <NodeDetail
              node={shown}
              via={via}
              isLive={live !== null}
              snapshot={snapshot}
              mockupOrigin={mockupOrigin}
              selectedState={selectedState ?? null}
              actionBusy={Boolean(actionBusy || checking)}
              actionFeedback={actionFeedback}
              casesReloadToken={casesReloadToken}
              index={index}
              onSelect={onSelect}
              onSelectState={onSelectState}
              onDefineAction={onDefineAction}
              onDevelopAction={onDevelopAction}
              onReadCases={onReadCases}
              onCasesAction={onCasesAction}
              onReadIterate={onReadIterate}
              onIterateAction={onIterateAction}
              onClearFeedback={onClearFeedback}
              onRefresh={onRefresh}
              onReveal={onReveal}
              onOverview={onOverview}
            />
          </>
        ) : (
          <Overview snapshot={snapshot} onSelect={onSelect} onRefresh={onRefresh} />
        )}
      </div>
    </main>
  )
}
