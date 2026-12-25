import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement, ReactNode } from 'react'
import type { ProductNode, ProductSnapshot } from '@shared/app-development'
import './app-development.css'

export type AppDevelopmentViewProps = {
  snapshot: ProductSnapshot | null
  selected: ProductNode | null
  notice: string
  /** Set when the selection is read through a reference. The source keeps ownership. */
  via: ProductNode | null
  onSelect: (node: ProductNode, via?: ProductNode) => void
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

/** Survives a rename or move, unlike the path. */
const foldKey = (node: ProductNode): string => node.id ?? node.key

type ProductIndex = {
  byKey: Map<string, ProductNode>
  byId: Map<string, ProductNode[]>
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
  const children = new Map<string | null, ProductNode[]>()
  for (const node of nodes) {
    if (node.id) byId.set(node.id, [...(byId.get(node.id) ?? []), node])
    // 父级缺失时挂到顶层，避免节点无声消失
    const parent = node.parentKey !== null && byKey.has(node.parentKey) ? node.parentKey : null
    const siblings = children.get(parent)
    if (siblings) siblings.push(node)
    else children.set(parent, [node])
  }
  return { byKey, byId, children }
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

function nodeMatches(node: ProductNode, query: string): boolean {
  return `${node.name}\n${node.path}\n${node.id ?? ''}`.toLowerCase().includes(query)
}

function visibleReferences(node: ProductNode, index: ProductIndex, query: string): string[] {
  return [...new Set(node.references)].filter(
    (id) =>
      !query ||
      id.toLowerCase().includes(query) ||
      (index.byId.get(id) ?? []).some((target) => nodeMatches(target, query)),
  )
}

function matchingKeys(
  nodes: ProductNode[],
  index: ProductIndex,
  query: string,
): Set<string> | null {
  if (!query) return null
  const keys = new Set<string>()
  for (const node of nodes) {
    if (!nodeMatches(node, query) && visibleReferences(node, index, query).length === 0) continue
    keys.add(node.key)
    for (const parent of ancestorsOf(node, index)) keys.add(parent.key)
  }
  return keys
}

function targetsAreScreens(owner: ProductNode, index: ProductIndex): boolean {
  return owner.references.every((id) =>
    (index.byId.get(id) ?? []).every((target) => target.kind === 'screen'),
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

export function AppDevelopmentTree({
  snapshot,
  selected,
  via,
  notice,
  onSelect,
  onRefresh,
  revealVersion,
  projectName,
  layout = OPEN_LAYOUT,
  onLayout,
}: AppDevelopmentViewProps): ReactElement {
  const nodes = snapshot?.nodes ?? NO_NODES
  const index = useMemo(() => buildIndex(nodes), [nodes])
  const complete = snapshot?.complete ?? false
  const panelCollapsed = layout.closed
  const [search, setSearch] = useState('')
  const collapsed = useMemo(() => new Set(layout.collapsed), [layout.collapsed])
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [scrollTarget, setScrollTarget] = useState<{ key: string } | null>(null)
  const rowElements = useRef(new Map<string, HTMLDivElement>())
  const handledReveal = useRef('')

  const query = search.trim().toLowerCase()
  const matches = useMemo(() => matchingKeys(nodes, index, query), [nodes, index, query])
  const live = findLive(selected, index)
  const activeKey = live && via ? `ref:${via.key}:${live.id}` : live?.key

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
        const hasChildren =
          (index.children.get(node.key) ?? []).some(
            (child) => !matches || matches.has(child.key),
          ) || visibleReferences(node, index, query).length > 0
        const expanded = hasChildren && (matches !== null || !collapsed.has(foldKey(node)))
        result.push({
          key: node.key,
          node,
          parentKey,
          level,
          hasChildren,
          expanded,
          heading: position === 0 ? heading : undefined,
        })
        if (expanded) addChildren(node, level + 1)
      })
    }
    const addReferences = (owner: ProductNode, level: number): void => {
      visibleReferences(owner, index, query).forEach((id, position) => {
        const targets = index.byId.get(id) ?? []
        const source = targets.length === 1 ? targets[0] : undefined
        const problem = targets.length > 1 ? '引用冲突' : complete ? '引用缺失' : '引用待核对'
        result.push({
          key: `ref:${owner.key}:${id}`,
          node: source ?? owner,
          via: source && owner,
          parentKey: owner.key,
          level,
          hasChildren: false,
          expanded: false,
          heading:
            position === 0
              ? targetsAreScreens(owner, index)
                ? '引用画面（只读）'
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
      const screens = items.filter((item) => item.kind === 'screen')
      const scenes = items.filter((item) => item.kind === 'scene')
      const nested = items.filter((item) => item.kind === 'feature' || item.kind === 'group')
      addNodes(screens, parent.key, level, `自有画面（${screens.length}）`)
      addNodes(scenes, parent.key, level, `自有场景（${scenes.length}）`)
      addReferences(parent, level)
      addNodes(nested, parent.key, level, '下级功能')
    }
    addNodes(index.children.get(null) ?? [], null, 1)
    return result
  }, [index, matches, collapsed, query, complete])

  useEffect(() => {
    if (!selected) {
      handledReveal.current = ''
      return
    }
    // 等节点出现在快照中再定位；普通刷新不会重新展开用户折叠的目录
    const token = `${revealVersion}:${activeKey}`
    if (!live || !activeKey || handledReveal.current === token) return
    handledReveal.current = token
    setFocusKey(activeKey)
    setScrollTarget({ key: activeKey })
    // 重新打开标签只恢复选择，保留用户收起的目录。主动定位才展开。
    if (revealVersion === 0) return
    const open = new Set(
      (via ? [...ancestorsOf(via, index), via] : ancestorsOf(live, index)).map(foldKey),
    )
    if (layout.closed || layout.collapsed.some((key) => open.has(key)))
      onLayout?.({ closed: false, collapsed: layout.collapsed.filter((key) => !open.has(key)) })
    if (matches && !matches.has(via?.key ?? live.key)) setSearch('')
  }, [selected, live, via, activeKey, index, matches, revealVersion, layout, onLayout])

  useEffect(() => {
    if (scrollTarget)
      rowElements.current.get(scrollTarget.key)?.scrollIntoView({ block: 'nearest' })
  }, [scrollTarget])

  const tabKey = rows.some((row) => row.key === focusKey) ? focusKey : rows[0]?.key

  const setExpanded = (node: ProductNode, expanded: boolean): void => {
    const key = foldKey(node)
    const rest = layout.collapsed.filter((item) => item !== key)
    onLayout?.({ ...layout, collapsed: expanded ? rest : [...rest, key] })
  }

  const focusRow = (key: string | null | undefined): void => {
    if (key) rowElements.current.get(key)?.focus()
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
        onSelect(row.node, row.via)
        break
      default:
        return
    }
    event.preventDefault()
  }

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
        </span>
        <div className="appdev-tree-tools">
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
                const { node, reference } = row
                const active = row.key === activeKey
                const indent = 6 + (row.level - 1) * 14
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
                      className={`appdev-row${active ? ' is-active' : ''}`}
                      style={{ paddingLeft: indent }}
                      title={reference?.title ?? `${KIND_LABEL[node.kind]} · ${node.path}`}
                      onFocus={() => setFocusKey(row.key)}
                      onClick={() => onSelect(node, row.via)}
                      onKeyDown={(event) => handleKeyDown(event, row, position)}
                    >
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
                      <KindIcon kind={reference?.broken ? 'screen' : node.kind} />
                      <span className="appdev-row-name">{reference?.name ?? node.name}</span>
                      {reference && (
                        <span className={`appdev-tag${reference.broken ? ' is-error' : ''}`}>
                          {reference.tag}
                        </span>
                      )}
                      {!reference && node.issues.length > 0 && (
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
          <span className="appdev-list-name">{node.name}</span>
          <span className={`appdev-list-note${showPath ? ' is-path' : ''}`}>
            {showPath ? node.path : node.description}
          </span>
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
  const kinds: ProductNode['kind'][] = ['group', 'feature', 'screen', 'scene']

  let summary = '从左侧功能目录选择一项，查看资料、引用和文件位置。'
  if (isError) summary = '未能完整读取产品资料。请查看下方诊断，处理后重新扫描。'
  else if (isEmpty)
    summary = '当前工作空间的 product/ 目录中没有找到有效的功能资料。添加资料后，可在这里重新扫描。'

  return (
    <>
      <header className="appdev-detail-head">
        <div className="appdev-heading">
          <h1>{isError ? '产品资料读取失败' : isEmpty ? '还没有功能资料' : '产品总览'}</h1>
          <p>{summary}</p>
        </div>
        <RefreshButton onRefresh={onRefresh} />
      </header>
      {nodes.length > 0 && (
        <dl className="appdev-counts">
          {kinds.map((kind) => (
            <div key={kind}>
              <dt>{KIND_LABEL[kind]}</dt>
              <dd>{nodes.filter((node) => node.kind === kind).length}</dd>
            </div>
          ))}
        </dl>
      )}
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

function NodeDetail({
  node,
  via,
  isLive,
  snapshot,
  index,
  onSelect,
  onRefresh,
  onReveal,
  onOverview,
}: {
  node: ProductNode
  via: ProductNode | null
  isLive: boolean
  snapshot: ProductSnapshot
  index: ProductIndex
  onSelect: (node: ProductNode, via?: ProductNode) => void
  onRefresh: () => void
  onReveal: (node: ProductNode) => void
  onOverview: () => void
}): ReactElement {
  const parents = isLive ? ancestorsOf(node, index) : []
  const crumbs = isLive && via ? [...ancestorsOf(via, index), via] : parents
  const children = isLive ? (index.children.get(node.key) ?? []) : []
  const feature = [...parents].reverse().find((parent) => parent.kind === 'feature')
  const sameId = node.id ? (index.byId.get(node.id) ?? []) : []
  const otherPlaces =
    isLive && node.bindable ? [] : sameId.filter((item) => !isLive || item.key !== node.key)
  const references = isLive ? [...new Set(node.references)] : []
  const usedBy =
    isLive && node.id && sameId.length === 1
      ? snapshot.nodes.filter(
          (item) => item.key !== node.key && item.references.includes(node.id ?? ''),
        )
      : []
  const isDirectory = node.kind === 'group' || node.kind === 'feature'
  const childSections: { title: string; kind: ProductNode['kind'] }[] = [
    { title: '分组', kind: 'group' },
    { title: node.kind === 'feature' ? '子功能' : '功能', kind: 'feature' },
    { title: '画面', kind: 'screen' },
    { title: '场景', kind: 'scene' },
  ]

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
                {parent.name}
              </button>
              <i aria-hidden="true">/</i>
            </span>
          ))}
          <span aria-current="page">{node.name}</span>
        </nav>
        {node.kind !== 'group' && (
          <span className="appdev-round">
            <span>轮次</span>
            <strong>{node.roundId ?? '未分轮'}</strong>
          </span>
        )}
      </div>
      {isLive && via && (
        <div className="appdev-banner">
          只读引用，由「{feature?.name ?? '来源功能'}」维护，此处不能修改。{' '}
          <button type="button" className="appdev-link" onClick={() => onSelect(node)}>
            去来源查看
          </button>
        </div>
      )}
      <header className="appdev-detail-head">
        <div className="appdev-heading">
          <h1>
            {node.name}
            <span className="appdev-kind">{KIND_LABEL[node.kind]}</span>
          </h1>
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

      <Section title="资料摘要">
        <p className={`appdev-description${node.description ? '' : ' is-muted'}`}>
          {node.description || '资料中没有填写摘要。'}
        </p>
        <dl className="appdev-meta">
          <div>
            <dt>对象标识</dt>
            <dd className="appdev-mono">{node.id ?? '未登记'}</dd>
          </div>
          {feature && (
            <div>
              <dt>所属功能</dt>
              <dd>
                <button type="button" className="appdev-link" onClick={() => onSelect(feature)}>
                  {feature.name}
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

      {childSections.map(({ title, kind }) => {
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
            const targets = index.byId.get(id) ?? []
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
                    onSelect={(target) => onSelect(target, targets.length === 1 ? node : undefined)}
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
  )
}

export function AppDevelopmentDetail({
  snapshot,
  selected,
  via,
  notice,
  onSelect,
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
              index={index}
              onSelect={onSelect}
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
