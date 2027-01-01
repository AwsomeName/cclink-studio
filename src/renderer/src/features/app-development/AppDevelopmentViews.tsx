import { remoteViewOnly } from '@shared/project-view'
import type { ProductScan } from '@shared/app-development'
import { productMenuEvents } from '../context-actions/app-development-context-surface'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { productNodeRound } from '@shared/app-development'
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
  ProductRoundPreview,
  ProductRoundPreviewInput,
  ProductNode,
  ProductSnapshot,
} from '@shared/app-development'
import { ProductNodeFiles } from './ProductNodeFiles'
import { CasesStationView } from './CasesStationView'
import { DevelopStationView, readyForDevelopment } from './DevelopStationView'
import { IterateStationView } from './IterateStationView'
import { MockupViewer } from './MockupViewer'
import { ProductTreeActions, type TreeAction } from './ProductTreeActions'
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
  readOnly?: boolean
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
  onSelect: (
    node: ProductNode,
    via?: ProductNode,
    stateName?: string | null,
    overview?: boolean,
  ) => void
  overviewVersion?: number
  onSelectState?: (node: ProductNode, stateName: string, via?: ProductNode) => void
  onTreeAction?: TreeAction
  onDefineAction?: (input: ProductDefineActionInput) => Promise<ProductDefineResult | null>
  onDevelopAction?: (input: ProductDevelopActionInput) => Promise<ProductDevelopResult | null>
  onReadCases?: (featurePath: string) => Promise<ProductCasesSnapshot | null>
  onCasesAction?: (input: ProductCasesActionInput) => Promise<ProductCasesResult | null>
  onPreviewRound?: (
    input: Omit<ProductRoundPreviewInput, 'workspacePath'>,
  ) => Promise<ProductRoundPreview>
  onReadIterate?: (featurePath: string) => Promise<ProductIterateSnapshot | null>
  onIterateAction?: (input: ProductIterateActionInput) => Promise<ProductIterateResult | null>
  onClearFeedback?: () => void
  onViewRun?: (id: string) => void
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

type TreeFilter =
  | 'warn'
  | 'wait'
  | 'done'
  | 'running'
  | 'all'
  | 'pending'
  | 'undecided'
  | 'confirmed'
  | 'issues'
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
  ancestors: ProductNode[]
  overview?: boolean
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

type TreeIndex = ProductIndex & {
  numbers: Map<string, string>
  statuses: Map<string, TreeStatus>
}

function buildTreeIndex(nodes: ProductNode[]): TreeIndex {
  const index = buildIndex(nodes)
  const statuses = new Map<string, TreeStatus>()
  // Number the full tree before filtering. Older Studio projects lack book numbering.
  const numbers = new Map<string, string>()
  function visit(key: string | null, prefix = '', owner?: ProductNode) {
    let directory = 0
    let screen = 0
    for (const child of index.children.get(key) ?? []) {
      const status = treeStatus(child, owner)
      if (status) statuses.set(child.key, status)
      if (child.kind === 'group' || child.kind === 'feature') {
        directory++
        const number = child.number || prefix + directory
        numbers.set(child.key, number)
        visit(child.key, number + '.', child.kind === 'feature' ? child : undefined)
      } else if (child.kind === 'screen') {
        screen++
        const number = child.screenIndex
          ? child.screenIndex + '.'
          : child.number || (child.parentScreenId ? prefix : '') + screen + '.'
        numbers.set(child.key, number)
        visit(child.key, number, owner)
      }
    }
  }
  visit(null)
  return { ...index, numbers, statuses }
}

// Only page edges inherit a feature's ledger. Nested features have their own batches.
function ownedPages(index: ProductIndex, root: ProductNode): ProductNode[] {
  return (index.children.get(root.key) ?? []).flatMap((child) =>
    child.kind === 'scene'
      ? [child]
      : child.kind === 'screen'
        ? [child, ...ownedPages(index, child)]
        : [],
  )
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

function nodeMatchesQuery(node: ProductNode, query: string, index: TreeIndex): boolean {
  const statesText = node.screenSpec?.states.map((s) => s.name).join(' ') ?? ''
  return `${index.numbers.get(node.key) ?? ''} ${node.name}\n${node.path}\n${node.id ?? ''}\n${statesText}`
    .toLowerCase()
    .includes(query)
}

function nodeMatchesFilter(node: ProductNode, filter: TreeFilter, index: TreeIndex): boolean {
  if (filter === 'all') return true
  if (filter === 'warn' || filter === 'wait' || filter === 'done') {
    if (node.issues.length || pendingAsks(node)) return filter === 'warn'
    return index.statuses.get(node.key)?.tone === filter
  }
  if (filter === 'running') return isRunning(node)
  if (filter === 'issues') return node.issues.length > 0
  if (filter === 'pending') return pendingAsks(node) > 0 || !!node.screenWorkflow?.pendingAsk
  if (filter === 'confirmed') {
    if (node.kind === 'screen' || node.kind === 'scene')
      return node.screenWorkflow?.confirmed === true
    if (node.kind === 'feature') return node.featureWorkflow?.designDone === true
    return false
  }
  if (filter === 'undecided') {
    if (node.kind === 'screen' || node.kind === 'scene')
      return node.screenWorkflow?.confirmed === false
    if (node.kind === 'feature') {
      const wf = node.featureWorkflow
      return wf ? !wf.designDone && wf.total > 0 : false
    }
    return false
  }
  return true
}

function visibleReferences(
  node: ProductNode,
  index: TreeIndex,
  query: string,
  filter: TreeFilter,
): string[] {
  return [...new Set(node.references)].filter((id) => {
    const targets = resolveReferenceTargets(id, index)
    const matchId = !query || id.toLowerCase().includes(query)
    if (targets.length !== 1)
      return matchId && (filter === 'all' || filter === 'issues' || filter === 'warn')
    return (
      (matchId || nodeMatchesQuery(targets[0], query, index)) &&
      nodeMatchesFilter(targets[0], filter, index)
    )
  })
}

function matchingKeys(
  nodes: ProductNode[],
  index: TreeIndex,
  query: string,
  filter: TreeFilter,
): Set<string> | null {
  if (!query && filter === 'all') return null
  const keys = new Set<string>()
  for (const node of nodes) {
    const match =
      (!query || nodeMatchesQuery(node, query, index)) && nodeMatchesFilter(node, filter, index)
    if (!match && visibleReferences(node, index, query, filter).length === 0) continue
    keys.add(node.key)
    for (const parent of ancestorsOf(node, index)) keys.add(parent.key)
  }
  return keys
}

function isRunning(node: ProductNode): boolean {
  const wf = node.screenWorkflow
  return (
    wf?.development === '开发中' ||
    wf?.lastRedraw?.state === 'running' ||
    node.featureWorkflow?.caseRun?.active === true ||
    node.featureWorkflow?.iterateJobs?.some((j) => j.status === 'running') ||
    [node.featureWorkflow?.casesStatus, node.featureWorkflow?.iterateStatus].some(
      (status) => status === '执行中' || status === '进行中' || status === 'running',
    )
  )
}

function pendingAsks(node: ProductNode): number {
  return (
    node.featureWorkflow?.pendingAsks ??
    node.askItems?.filter((ask) => !ask.chosen).length ??
    node.asks?.length ??
    0
  )
}

type TreeStatus = { tone: 'warn' | 'run' | 'wait' | 'done' | 'muted'; text: string }

function treeStatus(node: ProductNode, owner?: ProductNode): TreeStatus | undefined {
  const wf = node.screenWorkflow
  if (!wf) return
  const { design, development, badge, lastRedraw } = wf
  const warn = (text: string): TreeStatus => ({ tone: 'warn', text })
  if (wf.hasAlternativeB || design === '挑 A/B') return warn('挑 A/B')
  if (design === '需重定') return warn(design)
  if (wf.pendingAsk) return warn('待确认')
  for (const label of [development, badge]) {
    if (
      ['冲突', '需重定', '待定', '待确认', '挑 A/B', '需你定', '执行失败', '需重开发'].includes(
        label,
      )
    )
      return warn(label)
  }
  if (!wf.confirmed || design === '未定') return warn('待定')
  if (lastRedraw?.state === 'running') return { tone: 'run', text: '重画中' }
  if (lastRedraw?.state === 'queued') return { tone: 'run', text: '排队中' }
  for (const label of [development, badge]) {
    if (['开发中', '排队中'].includes(label)) return { tone: 'run', text: label }
    if (['待审查', '等待复核'].includes(label)) return { tone: 'wait', text: '等待复核' }
  }
  if (wf.finalSigned) return { tone: 'done', text: '已签收' }
  if (['已完成', '已完成（原有实现）', '已开发', '原有实现'].includes(development)) {
    const feature = owner?.featureWorkflow
    if (
      feature &&
      feature.total > 0 &&
      feature.completed === feature.total &&
      !feature.developmentDone
    )
      return { tone: 'wait', text: '等待复核' }
    return { tone: 'done', text: development.includes('原有实现') ? '原有实现' : '已开发' }
  }
  return { tone: 'muted', text: badge }
}

type Summary = { running: number; pending: number; conflicts: number }

function summarizeTree(index: TreeIndex): Map<string, Summary> {
  const summaries = new Map<string, Summary>()
  function visit(node: ProductNode): Summary {
    const status = index.statuses.get(node.key)
    const running = isRunning(node)
    const pending = status?.tone === 'warn' || status?.tone === 'wait' || status?.text === '排队中'
    const summary = {
      running: Number(running),
      pending: pendingAsks(node) + Number(pending && !node.issues.length),
      conflicts: Number(node.issues.length > 0),
    }
    for (const child of index.children.get(node.key) ?? []) {
      const sub = visit(child)
      summary.running += sub.running
      summary.pending += sub.pending
      summary.conflicts += sub.conflicts
    }
    summaries.set(node.key, summary)
    return summary
  }
  for (const root of index.children.get(null) ?? []) visit(root)
  return summaries
}

function summaryLabel(summary: Summary): string {
  return [
    summary.conflicts && `冲突 ${summary.conflicts}`,
    summary.pending && `待处理 ${summary.pending}`,
    summary.running && `运行中 ${summary.running}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

function KindIcon({ kind, nested }: { kind: ProductNode['kind']; nested?: boolean }): ReactElement {
  const paths: Record<ProductNode['kind'], ReactNode> = {
    group: <path d="M2 4.5v8h12v-7H8L6.5 3.5H2z" />,
    feature: <path d="m8 2 5.5 3v6L8 14l-5.5-3V5zM2.5 5 8 8l5.5-3M8 8v6" />,
    screen: nested ? (
      <path d="M3 10H2V2h8v1M6 5h8v9H6zM8 8h4" />
    ) : (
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
  onTreeAction,
  checking,
  actionBusy,
  snapshot,
  selected,
  via,
  notice,
  onSelect,
  onOverview,
  onRefresh,
  revealVersion,
  projectName,
  layout = OPEN_LAYOUT,
  onLayout,
}: AppDevelopmentViewProps): ReactElement {
  const nodes = snapshot?.nodes ?? NO_NODES
  const index = useMemo(() => buildTreeIndex(nodes), [nodes])
  const complete = snapshot?.complete ?? false
  const panelCollapsed = layout.closed
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<TreeFilter>('all')
  const [filteredFolds, setFilteredFolds] = useState<Set<string>>(() => new Set())
  const summaries = useMemo(() => summarizeTree(index), [index])
  const collapsed = useMemo(() => new Set(layout.collapsed), [layout.collapsed])
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [scrolled, setScrolled] = useState(false)
  const [scrollTarget, setScrollTarget] = useState<{ block: 'nearest' | 'center' } | null>(null)
  const rowElements = useRef(new Map<string, HTMLDivElement>())
  const handledReveal = useRef('')

  const query = search.trim().toLowerCase()
  const matches = useMemo(
    () => matchingKeys(nodes, index, query, filter),
    [nodes, index, query, filter],
  )
  const live = findLive(selected, index)
  const selectionKey = live && via ? `ref:${via.key}:${live.key}` : live?.key
  const parents = live ? (via ? [...ancestorsOf(via, index), via] : ancestorsOf(live, index)) : []
  const owner =
    live && (live.kind === 'feature' || live.kind === 'group')
      ? live
      : live &&
        ancestorsOf(live, index)
          .reverse()
          .find((n) => n.kind === 'feature')
  const folds = matches ? filteredFolds : collapsed
  const showOverview = live?.kind === 'feature' && !via && !folds.has(foldKey(live))
  const activeKey = showOverview ? `overview:${live.key}` : selectionKey
  const activeParents = showOverview ? [...parents, live] : parents
  const activeBranch = new Set(activeParents.map((parent) => parent.key))

  const rows = useMemo(() => {
    const result: TreeRow[] = []
    function walk(parentKey: string | null, ancestors: ProductNode[]): void {
      const level = ancestors.length + 1
      for (const node of index.children.get(parentKey) ?? []) {
        if (matches && !matches.has(node.key)) continue
        const refs = visibleReferences(node, index, query, filter)
        const hasChildren =
          node.kind === 'feature' ||
          refs.length > 0 ||
          (index.children.get(node.key) ?? []).some((child) => !matches || matches.has(child.key))
        const expanded = hasChildren && !(matches ? filteredFolds : collapsed).has(foldKey(node))
        result.push({ key: node.key, node, parentKey, level, ancestors, hasChildren, expanded })
        if (!expanded) continue
        const chain = [...ancestors, node]
        if (node.kind === 'feature') {
          result.push({
            key: `overview:${node.key}`,
            node,
            parentKey: node.key,
            level: level + 1,
            ancestors: chain,
            hasChildren: false,
            expanded: false,
            overview: true,
          })
        }
        walk(node.key, chain)
        const seen = new Set<string>()
        for (const id of refs) {
          const targets = resolveReferenceTargets(id, index)
          const source = targets.length === 1 ? targets[0] : undefined
          const key = `ref:${node.key}:${source?.key ?? id}`
          if (seen.has(key)) continue
          seen.add(key)
          const problem = targets.length > 1 ? '引用冲突' : complete ? '引用缺失' : '引用待核对'
          result.push({
            key,
            node: source ?? node,
            via: source && node,
            parentKey: node.key,
            level: level + 1,
            ancestors: chain,
            hasChildren: false,
            expanded: false,
            reference: {
              name: source?.name ?? id,
              tag: source ? (source.bindable ? '引用' : '引用待核对') : problem,
              broken: !source?.bindable,
              title: source
                ? `只读引用 · 来源 ${source.path}`
                : `${problem} · ${id} · 点击查看使用方的诊断`,
            },
          })
        }
      }
    }
    walk(null, [])
    return result
  }, [index, matches, collapsed, filteredFolds, query, filter, complete])

  const reveal = useCallback(
    (block: 'nearest' | 'center') => {
      if (!live || !selectionKey) return
      const open = new Set(
        (via ? [...ancestorsOf(via, index), via] : ancestorsOf(live, index)).map(foldKey),
      )
      if (matches) {
        const visible =
          matches.has((via ?? live).key) &&
          (!via ||
            visibleReferences(via, index, query, filter).some((id) =>
              resolveReferenceTargets(id, index).includes(live),
            ))
        if (!visible) {
          setSearch('')
          setFilter('all')
        }
        if (!visible || [...open].some((key) => filteredFolds.has(key)))
          setFilteredFolds(new Set([...filteredFolds].filter((key) => !open.has(key))))
      }
      if (layout.closed || layout.collapsed.some((key) => open.has(key)))
        onLayout?.({ closed: false, collapsed: layout.collapsed.filter((key) => !open.has(key)) })
      setScrollTarget({ block })
    },
    [live, selectionKey, via, index, matches, query, filter, filteredFolds, layout, onLayout],
  )

  useEffect(() => {
    if (!selectionKey) {
      handledReveal.current = ''
      return
    }
    const token = `${revealVersion}:${selectionKey}`
    if (handledReveal.current === token) return
    handledReveal.current = token
    if (revealVersion === 0) setScrollTarget({ block: 'nearest' })
    else reveal('nearest')
  }, [selectionKey, revealVersion, reveal])

  useEffect(() => {
    if (!scrollTarget || !activeKey) return
    setFocusKey(activeKey)
    rowElements.current.get(activeKey)?.scrollIntoView(scrollTarget)
    setScrollTarget(null)
  }, [scrollTarget, activeKey])

  useEffect(() => {
    if (panelCollapsed) setScrolled(false)
  }, [panelCollapsed])

  const tabKey = rows.some((row) => row.key === focusKey) ? focusKey : rows[0]?.key

  const setExpanded = (node: ProductNode, expanded: boolean): void => {
    const key = foldKey(node)
    if (matches) {
      const next = new Set(filteredFolds)
      if (expanded) next.delete(key)
      else next.add(key)
      setFilteredFolds(next)
      return
    }
    const rest = layout.collapsed.filter((item) => item !== key)
    onLayout?.({ ...layout, collapsed: expanded ? rest : [...rest, key] })
  }

  const focusRow = (key: string | null | undefined): void => {
    if (key) rowElements.current.get(key)?.focus()
  }

  const handleRowActivate = (row: TreeRow): void => {
    if (row.node.kind === 'feature' && !row.reference)
      onSelect(row.node, undefined, undefined, true)
    else onSelect(row.node, row.via)
  }

  const handleKeyDown = (
    event: KeyboardEvent<HTMLElement>,
    row: TreeRow,
    position: number,
  ): void => {
    if (event.target !== event.currentTarget && (event.key === 'Enter' || event.key === ' ')) return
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
        if (row.expanded) setExpanded(row.node, false)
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

  const expandAll = folds.size > 0
  const toggleAll = (): void => {
    const allExpandable = expandAll
      ? []
      : nodes
          .filter((n) => n.kind === 'feature' || index.children.has(n.key) || n.references.length)
          .map(foldKey)
    if (matches) {
      setFilteredFolds(new Set(allExpandable))
      return
    }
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
          功能目录 <span>({featureCount})</span>
        </span>
        <div className="appdev-tree-tools">
          <button
            type="button"
            className="appdev-icon-button appdev-overview"
            title="项目总览"
            aria-label="项目总览"
            aria-pressed={!selected}
            onClick={onOverview}
          >
            <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z" />
            </svg>
          </button>
          <button
            type="button"
            className="appdev-icon-button"
            title="定位当前选中项"
            aria-label="定位当前选中项"
            disabled={!live}
            onClick={() => reveal('center')}
          >
            <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="4.5" />
              <path d="M8 1v3M8 12v3M1 8h3M12 8h3" />
            </svg>
          </button>
          {snapshot && onTreeAction && (
            <ProductTreeActions
              placement="sidebar"
              snapshot={snapshot}
              run={onTreeAction}
              busy={checking || actionBusy}
            />
          )}
          {!panelCollapsed && (
            <button
              type="button"
              className="appdev-icon-button"
              title={expandAll ? '全部展开' : '全部折叠'}
              aria-label={expandAll ? '全部展开' : '全部折叠'}
              onClick={toggleAll}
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
            aria-label={panelCollapsed ? '展开功能目录' : '收起功能目录'}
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
            <span className="appdev-collapse-label">{panelCollapsed ? '展开' : '收起'}</span>
          </button>
        </div>
      </header>
      {!panelCollapsed && (
        <div className="appdev-search">
          <input
            type="search"
            value={search}
            placeholder="搜索编号、功能、画面、路径…"
            aria-label="搜索功能目录"
            onChange={(event) => {
              setSearch(event.target.value)
              setFilteredFolds(new Set())
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search) {
                event.stopPropagation()
                setSearch('')
              }
            }}
          />
          <select
            className="appdev-filter-select"
            aria-label="按状态筛选"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value as TreeFilter)
              setFilteredFolds(new Set())
            }}
          >
            <option value="all">全部</option>
            <option value="warn">需关注</option>
            <option value="wait">待复核</option>
            <option value="done">已完成</option>
            <option value="running">运行中</option>
            <option value="undecided">未定</option>
            <option value="confirmed">已定</option>
            <option value="pending">待你定</option>
            <option value="issues">待核对</option>
          </select>
        </div>
      )}
      {!panelCollapsed && scrolled && activeParents.length > 0 && (
        <nav className="appdev-ancestors" aria-label="父级路径">
          第 {activeParents.length + 1} 层
          {activeParents.map((parent) => (
            <button type="button" key={parent.key} onClick={() => onSelect(parent)}>
              {displayNodeLabel(parent)}
            </button>
          ))}
        </nav>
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
        <div
          className="appdev-tree-scroll"
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 28)}
        >
          {emptyText ? (
            <div className="appdev-tree-empty" role="status">
              {emptyText}
              {snapshot && nodes.length === 0 && onTreeAction && (
                <ProductTreeActions
                  placement="empty"
                  snapshot={snapshot}
                  run={onTreeAction}
                  busy={checking || actionBusy}
                />
              )}
            </div>
          ) : (
            <div role="tree" aria-label="产品功能树">
              {rows.map((row, position) => {
                const { node, reference, overview } = row
                const active = row.key === activeKey
                const original = !reference && !overview
                const wf = original && node.featureWorkflow
                const number = original && index.numbers.get(node.key)
                const round = original && productNodeRound(node)
                const counts = summaries.get(node.key)!
                const summary = row.hasChildren && !row.expanded ? summaryLabel(counts) : ''
                const issues = original && node.issues.length > 0
                const status = original && index.statuses.get(node.key)
                const attention = counts.conflicts > 0 || counts.pending > 0
                return (
                  <div
                    key={row.key}
                    ref={(element) => {
                      if (element) rowElements.current.set(row.key, element)
                      else rowElements.current.delete(row.key)
                    }}
                    role="treeitem"
                    aria-level={row.level}
                    aria-selected={active}
                    aria-expanded={row.hasChildren ? row.expanded : undefined}
                    tabIndex={row.key === tabKey ? 0 : -1}
                    className={`appdev-row${active ? ' is-active' : ''}${original && activeBranch.has(node.key) ? ' is-ancestor' : ''}${node.kind === 'group' ? ' is-group-row' : ''}${overview ? ' is-overview' : ''}${reference ? ' is-reference' : ''}`}
                    title={
                      overview
                        ? `${node.name} · 总览`
                        : (reference?.title ??
                          `${node.parentScreenId ? '子页面' : KIND_LABEL[node.kind]} · ${node.path}`)
                    }
                    onFocus={() => setFocusKey(row.key)}
                    onClick={() => handleRowActivate(row)}
                    {...productMenuEvents(
                      node,
                      {
                        reference: reference ? (reference.broken ? 'broken' : 'source') : undefined,
                      },
                      (event) => handleKeyDown(event, row, position),
                    )}
                  >
                    <span className="appdev-guides" aria-hidden="true">
                      {row.ancestors.map((parent) => (
                        <i
                          key={parent.key}
                          className={activeBranch.has(parent.key) ? 'is-active' : ''}
                        />
                      ))}
                    </span>
                    {row.hasChildren ? (
                      <button
                        type="button"
                        className="appdev-chevron"
                        tabIndex={-1}
                        aria-label={`${row.expanded ? '收起' : '展开'}${node.name}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          setExpanded(node, !row.expanded)
                        }}
                      >
                        {row.expanded ? '▾' : '▸'}
                      </button>
                    ) : (
                      <span className="appdev-chevron" aria-hidden="true" />
                    )}
                    {overview ? (
                      <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
                        <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
                        <path d="M5 6h6M5 10h4" />
                      </svg>
                    ) : reference ? (
                      <svg className="appdev-icon" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M3 13 13 3M5 3h8v8" />
                      </svg>
                    ) : node.kind === 'feature' ? (
                      <span
                        aria-hidden="true"
                        className={`appdev-feature-dot ${attention ? 'has-alert' : counts.running ? 'running' : wf && wf.developmentDone ? 'complete' : ''}`}
                      />
                    ) : (
                      <KindIcon kind={node.kind} nested={!!node.parentScreenId} />
                    )}
                    {number && <span className="appdev-row-number">{number}</span>}
                    <span className="appdev-row-name">
                      {overview ? '总览' : (reference?.name ?? node.name)}
                    </span>
                    {round && /^R[1-9]\d*$/.test(round) && round !== 'R1' && (
                      <span className="appdev-tree-round">{round}</span>
                    )}
                    {overview && pendingAsks(node) > 0 && (
                      <span className="appdev-screen-badge is-warn">待确认</span>
                    )}
                    {reference?.broken && (
                      <span className="appdev-screen-badge is-warn">{reference.tag}</span>
                    )}
                    {issues ? (
                      <span
                        className="appdev-row-issue appdev-screen-badge is-warn"
                        title={node.issues.join('\n')}
                      >
                        {node.issues.some((issue) => /冲突|重复/.test(issue)) ? '冲突' : '待核对'}
                      </span>
                    ) : summary ? (
                      <span
                        className={`appdev-rollup${attention ? ' has-alert' : ''}`}
                        title={summary}
                      >
                        {summary}
                      </span>
                    ) : wf && wf.finalSigned && !attention && !counts.running ? (
                      <span className="appdev-done-check" title="已签收" aria-label="已签收">
                        ✓
                      </span>
                    ) : wf ? (
                      <span
                        className={`appdev-progress-badge is-${wf.badgeTone}`}
                        title={
                          wf.designDone
                            ? `设计已定 ${wf.confirmed}/${wf.total}，开发完成 ${wf.completed}/${wf.total}`
                            : `设计已定 ${wf.confirmed}/${wf.total}`
                        }
                      >
                        {wf.pendingAsks && wf.total ? `${wf.confirmed}/${wf.total}` : wf.badgeText}
                      </span>
                    ) : (
                      status &&
                      (status.tone === 'done' ? (
                        <span
                          className="appdev-done-check"
                          title={status.text}
                          aria-label={status.text}
                        >
                          ✓
                        </span>
                      ) : (
                        <span className={`appdev-screen-badge is-${status.tone}`}>
                          {status.text}
                        </span>
                      ))
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      {!panelCollapsed && <ProductNodeFiles owner={owner ?? undefined} snapshot={snapshot} />}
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
  const casesCount = workflow?.casesCount ? String(workflow.casesCount) : ''
  const items: Array<{
    key: StationKey
    num: string
    label: string
    meta: string
    done: boolean
    title: string
  }> = [
    {
      key: 'define',
      num: '1',
      label: '定产品',
      meta: defineCount,
      done: Boolean(workflow?.designDone),
      title: '确认功能待你定与各画面设计定稿',
    },
    {
      key: 'develop',
      num: '2',
      label: '开发',
      meta: devCount,
      done: Boolean(workflow?.developmentDone),
      title: '单张/合批派工开发并完成整功能复核',
    },
    {
      key: 'cases',
      num: '3',
      label: '验收清单',
      meta: casesCount,
      done: Boolean(workflow?.casesConfirmed),
      title: '验收清单非空且无待拍板规则即可直通',
    },
    {
      key: 'iterate',
      num: '4',
      label: '实机与迭代',
      meta: workflow?.finalSigned ? '已签收' : '',
      done: Boolean(workflow?.finalSigned),
      title: '真机测试、对照走查与本人签收',
    },
  ]

  return (
    <nav className="appdev-stations" aria-label="研发阶段">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          aria-pressed={activeStation === item.key}
          title={[item.title, item.meta].filter(Boolean).join(' · ')}
          className={`appdev-station-pill${activeStation === item.key ? ' is-active' : ''}${item.done ? ' is-done' : ''}`}
          onClick={() => onChange(item.key)}
        >
          <span className="appdev-station-num">{item.num}</span>
          <span>{item.label}</span>
        </button>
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
    summary = '从空白功能开始，或勾选源码扫描建议。只在 product/ 建档，项目源码保持原样。'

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
  treeActions,
  node,
  via,
  feature,
  siblingScreens,
  parentScreen,
  childScreens,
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
  treeActions?: ReactNode
  node: ProductNode
  via: ProductNode | null
  feature: ProductNode | undefined
  siblingScreens: ProductNode[]
  parentScreen?: ProductNode
  childScreens: ProductNode[]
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
  const [showSpec, setShowSpec] = useState(true)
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
      requestId: crypto.randomUUID(),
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
              title={
                swf.lastRedraw.detail || swf.lastRedraw.note || `重画批次 ${swf.lastRedraw.turnId}`
              }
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
              {swf.lastRedraw?.state === 'running' && feature && node.id ? (
                <button
                  type="button"
                  className="appdev-button"
                  disabled={actionBusy}
                  onClick={() =>
                    void onDefineAction?.({
                      action: 'cancelRedraw',
                      screenId: node.id!,
                      featurePath: feature.path,
                      turnId: swf.lastRedraw!.turnId,
                    })
                  }
                >
                  取消重画
                </button>
              ) : (
                <button
                  type="button"
                  className={`appdev-button${redrawOpen ? ' is-active' : ''}`}
                  disabled={actionBusy || Boolean(swf.busy)}
                  title={swf.busy ? '先停下本画面的开发任务' : '在独立的后台会话中重画'}
                  onClick={() => {
                    setDispatchPreviewOpen(false)
                    setRedrawOpen((v) => !v)
                  }}
                >
                  {swf.lastRedraw &&
                  ['已结束，未回传', '执行失败', '运行待核对'].includes(swf.lastRedraw.state)
                    ? '重试重画'
                    : '重画'}
                </button>
              )}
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
              <code>runs/2-develop/screens.json</code>，并自动启动后台开发会话。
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
              确认派发后台开发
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
                去 ② 开发查看本页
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
            <span>将启动独立后台会话，完成后自动回传样稿状态。</span>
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
              派发后台重画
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

      {treeActions}
      {!via && (parentScreen || childScreens.length > 0) && (
        <nav className="appdev-page-links" aria-label="上下级画面">
          {parentScreen && (
            <button type="button" onClick={() => onSelect(parentScreen)}>
              ← 上级 · {parentScreen.name}
            </button>
          )}
          {childScreens.length > 0 && <span>下级子页面 ({childScreens.length})</span>}
          {childScreens.map((child) => (
            <button key={child.key} type="button" onClick={() => onSelect(child)}>
              {child.name} →
            </button>
          ))}
        </nav>
      )}
      {hasRichSpec ? (
        <div className={`appdev-split${showSpec ? '' : ' is-wide'}`}>
          <div className="appdev-split-left">
            <MockupViewer
              node={node}
              mockupOrigin={mockupOrigin}
              mockupPath={node.mockupPath}
              alternativeMockupPath={node.alternativeMockupPath}
              hasAlternativeB={hasB}
              showSpec={showSpec}
              onToggleSpec={() => setShowSpec((value) => !value)}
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

          {showSpec && (
            <div className="appdev-split-right">
              {currentStateObj && (
                <div className="appdev-current-state-card">
                  <div className="appdev-current-state-title">
                    当前状态 · {currentStateObj.name}
                  </div>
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
          )}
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
  treeActions,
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
  onPreviewRound,
  onIterateAction,
  onClearFeedback,
  onRefresh,
  onReveal,
  ownerFeature,
  station,
  setStation,
}: {
  treeActions?: ReactNode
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
  onPreviewRound?: AppDevelopmentViewProps['onPreviewRound']
  onReadIterate?: AppDevelopmentViewProps['onReadIterate']
  onIterateAction?: AppDevelopmentViewProps['onIterateAction']
  onClearFeedback?: () => void
  onRefresh: () => void
  onReveal: (node: ProductNode) => void
  ownerFeature?: ProductNode
  station: StationKey
  setStation: (station: StationKey) => void
}): ReactElement {
  const parents = isLive ? ancestorsOf(node, index) : []
  const children = isLive ? (index.children.get(node.key) ?? []) : []
  const sourceFeature = [...parents].reverse().find((parent) => parent.kind === 'feature')
  const parent = parents.at(-1)
  const featureScreens = useMemo(
    () =>
      ownerFeature ? ownedPages(index, ownerFeature).filter((page) => page.kind === 'screen') : [],
    [index, ownerFeature],
  )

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
  const stationScopes = useMemo(() => {
    if ((station !== 'develop' && station !== 'cases') || !isLive) return []
    if (!isDirectory)
      return ownerFeature
        ? [{ feature: ownerFeature, focus: node, screens: [node, ...ownedPages(index, node)] }]
        : []
    return snapshot.nodes
      .filter(
        (child) =>
          child.kind === 'feature' && (child === node || ancestorsOf(child, index).includes(node)),
      )
      .map((feature) => ({ feature, focus: undefined, screens: ownedPages(index, feature) }))
  }, [station, isLive, isDirectory, node, ownerFeature, snapshot, index])
  const batches = stationScopes.flatMap(({ feature, screens }) => {
    const ready = screens.filter(readyForDevelopment)
    return ready.length && feature.bindable
      ? [
          {
            featurePath: feature.path,
            screens: Object.fromEntries(ready.map((s) => [s.id!, s.screenWorkflow!.digest!])),
          },
        ]
      : []
  })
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

      {station === 'develop' && isLive && (isDirectory || showStations) ? (
        <>
          {stationScopes.length === 0 && <p>下属暂无可开发的功能。</p>}
          {batches.length > 1 && !via && node.bindable && onDevelopAction && (
            <div className="appdev-pick-bar">
              <span>
                共 {batches.length} 个功能，含{' '}
                {batches.reduce((n, b) => n + Object.keys(b.screens).length, 0)}{' '}
                个可派发页面或场景。共用一条会话，按功能回传。
              </span>
              <button
                type="button"
                className="appdev-button is-primary"
                disabled={actionBusy}
                onClick={() =>
                  void onDevelopAction({
                    action: 'enqueue',
                    ...batches[0],
                    additionalFeatures: batches.slice(1),
                    requestId: crypto.randomUUID(),
                  })
                }
              >
                合批派发全部已定稿页面
              </button>
            </div>
          )}
          {stationScopes.map(({ feature, screens, focus }, i) => (
            <DevelopStationView
              key={JSON.stringify([node.key, feature.key])}
              feature={feature}
              focus={focus}
              screens={screens}
              actionBusy={actionBusy}
              actionFeedback={i === 0 ? actionFeedback : null}
              onDevelopAction={
                !via && node.bindable && feature.bindable ? onDevelopAction : undefined
              }
              onClearFeedback={onClearFeedback}
              onOpenScreen={(screen) => {
                setStation('define')
                onClearFeedback?.()
                onSelect(screen)
              }}
            />
          ))}
        </>
      ) : station === 'cases' && isLive && (isDirectory || showStations) ? (
        <>
          {!stationScopes.length && <p>下属暂无功能。</p>}
          {stationScopes.map(({ feature, screens, focus }, i) => (
            <CasesStationView
              key={JSON.stringify([node.key, feature.key])}
              feature={feature}
              screens={screens}
              focus={focus}
              reloadToken={casesReloadToken ?? 0}
              actionBusy={actionBusy}
              actionFeedback={i === 0 ? actionFeedback : null}
              onReadCases={onReadCases}
              onCasesAction={!via && node.bindable && feature.bindable ? onCasesAction : undefined}
              onClearFeedback={onClearFeedback}
              onOpenScreen={(screen) => {
                setStation('define')
                onClearFeedback?.()
                onSelect(screen)
              }}
              onIterate={() => {
                if (isDirectory && feature.key !== node.key) onSelect(feature)
                onClearFeedback?.()
                setStation('iterate')
              }}
            />
          ))}
        </>
      ) : showStations && ownerFeature && station === 'iterate' ? (
        <IterateStationView
          focusId={isDirectory ? undefined : (node.id ?? undefined)}
          key={JSON.stringify([ownerFeature.key, node.key])}
          mockupOrigin={mockupOrigin}
          feature={ownerFeature}
          screens={ownedPages(index, ownerFeature)}
          reloadToken={casesReloadToken ?? 0}
          actionBusy={actionBusy}
          actionFeedback={actionFeedback}
          onPreviewRound={isLive && !via ? onPreviewRound : undefined}
          onReadIterate={isLive ? onReadIterate : undefined}
          onIterateAction={
            isLive && !via && node.bindable && ownerFeature.bindable ? onIterateAction : undefined
          }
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
          treeActions={treeActions}
          key={node.key}
          node={node}
          via={via}
          feature={sourceFeature}
          siblingScreens={featureScreens}
          parentScreen={parent?.kind === 'screen' ? parent : undefined}
          childScreens={children.filter((child) => child.kind === 'screen')}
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

          {node.kind === 'scene' ? (
            <div className="appdev-scene" aria-label="无界面场景">
              {isLive &&
                !via &&
                node.bindable &&
                sourceFeature?.bindable &&
                node.screenWorkflow &&
                node.id &&
                onDefineAction && (
                  <button
                    type="button"
                    className="appdev-button"
                    disabled={actionBusy || node.screenWorkflow.busy || !node.screenWorkflow.digest}
                    onClick={() =>
                      void onDefineAction({
                        action: node.screenWorkflow!.confirmed ? 'withdraw' : 'confirm',
                        featurePath: sourceFeature.path,
                        screenId: node.id!,
                        expectedDigest: node.screenWorkflow!.digest!,
                      })
                    }
                  >
                    {node.screenWorkflow.confirmed ? '撤回确认' : '确认设计'}
                  </button>
                )}
              {[
                ['触发条件', node.sceneSpec?.trigger],
                ['系统响应', node.sceneSpec?.response || node.description],
                ['可观察结果', node.sceneSpec?.result],
              ].map(([label, text]) => (
                <section key={label}>
                  <h2>{label}</h2>
                  <p>{text || '暂未填写'}</p>
                </section>
              ))}
            </div>
          ) : node.role ? (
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

function projectTasks(nodes: ProductNode[]) {
  const tasks: {
    key: string
    cancel?: ProductCasesActionInput
    label: string
    status: string
    active: boolean
    conversationId?: string
    runId?: string
    at: string
  }[] = []
  for (const node of nodes) {
    for (const job of node.featureWorkflow?.devJobs ?? []) {
      // Legacy draft registrations have no associated background turn.
      if (!job.conversationId || !job.runId) continue
      tasks.push({
        key: node.key + job.jobId,
        label: '开发 · ' + node.name + ' / ' + job.label,
        status: (job.reportedAt ? '已回传 · ' : '') + job.status,
        active: ['排队中', '开发中', '待审查'].includes(job.status),
        conversationId: job.conversationId,
        runId: job.runId,
        at: job.startedAt ?? '',
      })
    }
    for (const job of node.featureWorkflow?.iterateJobs ?? []) {
      if (!job.conversationId || !job.runId) continue
      tasks.push({
        key: node.key + job.jobId,
        label: '实机 · ' + job.label,
        status: (job.reportedAt ? '已回传 · ' : '') + job.status,
        active: job.status === 'running' || job.status === '排队中',
        conversationId: job.conversationId,
        runId: job.runId,
        at: job.startedAt ?? '',
      })
    }
    const author = node.featureWorkflow?.caseRun
    if (author?.conversationId && author.runId)
      tasks.push({
        key: node.key + author.jobId,
        label: '验收清单 · ' + node.name,
        status: (author.reportedAt ? '已回传 · ' : '') + author.status,
        active: author.active,
        conversationId: author.conversationId,
        runId: author.runId,
        at: author.startedAt ?? '',
        cancel:
          author.active && node.bindable
            ? { action: 'cancelAuthor', featurePath: node.path, jobId: author.jobId }
            : undefined,
      })
    const redraw = node.screenWorkflow?.lastRedraw
    if (redraw?.conversationId && redraw.runId)
      tasks.push({
        key: node.key + redraw.turnId,
        label: '重画 · ' + node.name,
        status:
          (redraw.reportedAt ? '已回传 · ' : '') +
          (redraw.state === 'running'
            ? '重画中'
            : redraw.state === 'queued'
              ? '排队中'
              : redraw.state),
        active: ['running', 'queued'].includes(redraw.state),
        conversationId: redraw.conversationId,
        runId: redraw.runId,
        at: redraw.startedAt ?? '',
      })
  }
  const grouped = new Map<string, (typeof tasks)[number]>()
  for (const t of tasks) {
    const key = t.conversationId && t.runId ? JSON.stringify([t.conversationId, t.runId]) : t.key
    const previous = grouped.get(key)
    if (!previous) grouped.set(key, t)
    else {
      previous.label += '、' + t.label
      previous.active ||= t.active
      previous.status += ' / ' + t.status
    }
  }
  return [...grouped.values()].sort(
    (a, b) => Number(b.active) - Number(a.active) || b.at.localeCompare(a.at),
  )
}

export function AppDevelopmentDetail({
  readOnly,
  overviewVersion,
  onViewRun,
  onTreeAction,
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
  onPreviewRound,
  onIterateAction,
  onClearFeedback,
  onRefresh,
  onReveal,
}: AppDevelopmentViewProps): ReactElement {
  const nodes = snapshot?.nodes ?? NO_NODES
  const index = useMemo(() => buildIndex(nodes), [nodes])
  const live = findLive(selected, index)
  const shown = live ?? selected
  const scroller = useRef<HTMLDivElement>(null)
  const [station, setStation] = useState<StationKey>('define')
  useEffect(() => {
    if (overviewVersion) setStation('define')
  }, [overviewVersion])
  const crumbs = !live ? [] : via ? [...ancestorsOf(via, index), via] : ancestorsOf(live, index)
  const ownerFeature =
    live?.kind === 'group'
      ? undefined
      : live?.kind === 'feature'
        ? live
        : [...crumbs].reverse().find((parent) => parent.kind === 'feature')
  const treeActions = snapshot && onTreeAction && !via && (!shown || live) && (
    <ProductTreeActions
      key={JSON.stringify([snapshot.productId, live?.path, live?.id])}
      placement="detail"
      snapshot={snapshot}
      node={live}
      run={onTreeAction}
      busy={checking || actionBusy}
    />
  )
  const tasks = useMemo(() => projectTasks(nodes), [nodes])
  const [open, setOpen] = useState(false)
  const popover = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (
        !popover.current?.contains(e.target as Node) &&
        !trigger.current?.contains(e.target as Node)
      )
        setOpen(false)
    }
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [selected?.key, station, overviewVersion])

  return (
    <main className="appdev-detail" aria-label="App 开发详情">
      <header className="appdev-objectbar">
        <nav className="appdev-breadcrumb" aria-label="对象位置">
          {crumbs.length > 0 && (
            <span className="appdev-crumbs">
              {crumbs.map((parent) => (
                <button type="button" key={parent.key} onClick={() => onSelect(parent)}>
                  {parent.name} ›
                </button>
              ))}
            </span>
          )}
          <strong aria-current="page" title={shown?.name}>
            {shown?.name ?? '项目总览'}
          </strong>
          {shown && shown.kind !== 'group' && (
            <span className="appdev-round">{productNodeRound(shown) ?? '未分轮'}</span>
          )}
        </nav>
        <StationStepper
          workflow={
            ownerFeature?.featureWorkflow && live?.screenWorkflow
              ? {
                  ...ownerFeature.featureWorkflow,
                  casesConfirmed: !!live.screenWorkflow.casesConfirmed,
                  finalSigned: !!live.screenWorkflow.finalSigned,
                }
              : ownerFeature?.featureWorkflow
          }
          activeStation={station}
          onChange={(next) => {
            setStation(next)
            onClearFeedback?.()
          }}
        />
        <button
          type="button"
          ref={trigger}
          className="appdev-run-status"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {tasks.filter((t) => t.active).length} 执行中 ▾
        </button>
      </header>
      {open && (
        <div ref={popover} className="appdev-run-popover" role="region" aria-label="项目后台任务">
          <strong>项目后台任务</strong>
          {!tasks.length && <p>暂无后台派发记录</p>}
          {tasks.map((task) => (
            <div key={task.key} className="appdev-run-row">
              <div>
                <strong>{task.label}</strong>
                <span>{task.status}</span>
              </div>
              {task.cancel && onCasesAction && (
                <button
                  type="button"
                  className="appdev-link"
                  disabled={actionBusy}
                  onClick={() => void onCasesAction(task.cancel!)}
                >
                  取消停跑
                </button>
              )}
              {task.conversationId && onViewRun && (
                <button
                  type="button"
                  className="appdev-link"
                  onClick={() => {
                    setOpen(false)
                    onViewRun(task.conversationId!)
                  }}
                >
                  看过程 ↗
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="appdev-detail-inner" ref={scroller}>
        {readOnly && (
          <div className="appdev-banner" role="status">
            {remoteViewOnly}
            {(snapshot as ProductScan | null)?.canReadBinary === false &&
              ' · 当前连接不支持读取图片'}
          </div>
        )}
        {notice && (
          <div className="appdev-banner" role="status">
            {notice}
          </div>
        )}
        {(!live || live.kind !== 'screen' || station !== 'define') && treeActions}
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
              treeActions={station === 'define' ? treeActions : undefined}
              node={shown}
              via={via}
              isLive={live !== null}
              snapshot={snapshot}
              mockupOrigin={mockupOrigin}
              selectedState={selectedState ?? null}
              actionBusy={Boolean(readOnly || actionBusy || checking)}
              actionFeedback={actionFeedback}
              casesReloadToken={casesReloadToken}
              index={index}
              onSelect={onSelect}
              onSelectState={onSelectState}
              onDefineAction={onDefineAction}
              onDevelopAction={onDevelopAction}
              onReadCases={onReadCases}
              onCasesAction={onCasesAction}
              onPreviewRound={onPreviewRound}
              onReadIterate={onReadIterate}
              onIterateAction={onIterateAction}
              onClearFeedback={onClearFeedback}
              onRefresh={onRefresh}
              onReveal={onReveal}
              ownerFeature={ownerFeature}
              station={station}
              setStation={setStation}
            />
          </>
        ) : (
          <Overview snapshot={snapshot} onSelect={onSelect} onRefresh={onRefresh} />
        )}
      </div>
    </main>
  )
}
