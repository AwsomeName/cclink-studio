import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { FileTreeRow } from '../../components/sidebar/file-tree-row'
import { SearchPanelView } from '../../components/sidebar/SearchPanel'
import { FileTreeHeading } from '../../components/sidebar/file-tree-heading'
import { IconRefresh, IconSearch } from '../../components/common/Icons'
import { useHub } from './hub-context'
import type { Research } from './research-model'
import {
  repositoryTree,
  projectFiles,
  searchSnapshot,
  type HubNode,
  type MatchMode,
  type FileScope,
} from './hub-files'

function ScopeBar({
  scope,
  select,
  r,
}: {
  scope: FileScope
  select: (v: FileScope) => void
  r: Research
}) {
  const { current, hidden, go } = useHub()
  const options = r.projects.filter((p) => !hidden(p) || p === current)
  return (
    <div className="hub-file-scope">
      <div className="hub-flex">
        <button
          aria-pressed={scope === 'current'}
          disabled={!options.length}
          onClick={() => select('current')}
        >
          当前项目
        </button>
        <button aria-pressed={scope === 'all'} onClick={() => select('all')}>
          全部仓库
        </button>
      </div>
      {scope === 'current' ? (
        <select
          aria-label="当前研发项目"
          value={current?.id ?? ''}
          onChange={(e) => go('project:' + e.target.value)}
        >
          <option value="" disabled>
            选择研发项目
          </option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.archived ? ' · 已归档' : ''}
            </option>
          ))}
        </select>
      ) : (
        <small title={r.data.repository ?? r.data.directory}>
          {(r.data.repository ?? r.data.directory).split('/').at(-1)} ·{' '}
          {r.data.revision?.slice(0, 7) ?? '本机只读'}
        </small>
      )}
    </div>
  )
}
function Highlight({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  return i < 0 ? (
    <>{text}</>
  ) : (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  )
}
function HubSearch({ r, groups }: { r: Research; groups: HubNode[] }) {
  const { mode, current, openFile } = useHub()
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<FileScope>('all')
  const [by, setBy] = useState<MatchMode>('both')
  const input = useRef<HTMLDivElement>(null)
  const q = query.trim()
  const paths = useMemo(
    () =>
      scope === 'all'
        ? r.data.files
        : [...new Set(groups.flatMap((x) => x.children?.map((n) => n.path) ?? []))],
    [r, groups, scope],
  )
  const hits = useMemo(() => searchSnapshot(paths, r.data.documents, q, by), [paths, r, q, by])
  useEffect(() => {
    if (mode === 'search') input.current?.querySelector('input')?.focus()
  }, [mode])
  function open(hit: (typeof hits)[number]) {
    openFile({ path: hit.path, query: hit.line ? q : undefined }, scope)
  }
  function first() {
    if (hits.length) open(hits[0])
  }
  return (
    <div ref={input} className="hub-finder" hidden={mode !== 'search'}>
      <header>
        <IconSearch />
        搜索
      </header>
      <SearchPanelView
        query={query}
        setQuery={(v) => setQuery(v.slice(0, 256))}
        handleKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) first()
        }}
        handleSearch={first}
        results={hits.slice(0, 250)}
        truncated={hits.length > 250}
        onOpen={open}
        placeholder="搜索文件名和正文"
        controls={
          <>
            <ScopeBar r={r} scope={scope} select={setScope} />
            <div className="hub-search-options">
              <select
                aria-label="匹配范围"
                value={by}
                onChange={(e) => setBy(e.target.value as MatchMode)}
              >
                <option value="both">文件名和正文</option>
                <option value="file">仅文件名</option>
                <option value="text">仅正文</option>
              </select>
              <small role="status">
                {scope === 'current' && !current
                  ? '请先选择研发项目'
                  : q
                    ? '匹配 ' + hits.length + ' 个文件'
                    : '正文仅搜索已载入的文本'}
              </small>
            </div>
          </>
        }
        renderResult={(item) => (
          <>
            <strong>
              <Highlight text={item.name} q={q} />
            </strong>
            <small>
              {item.path}
              {item.line ? ' · 第 ' + item.line + ' 行' : ''}
            </small>
            {item.snippet && (
              <span>
                <Highlight text={item.snippet} q={q} />
              </span>
            )}
          </>
        )}
      />
      {!q && (
        <div className="hub-quick-search">
          <small>快速查找</small>
          {['项目管理', '跨项目', '验收', 'status.json'].map((term) => (
            <button
              key={term}
              className="sidebar-item"
              onClick={() => {
                setQuery(term)
                input.current?.querySelector('input')?.focus()
              }}
            >
              <IconSearch />
              {term}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function HubExplorer({ r }: { r: Research }) {
  const {
    mode,
    current,
    route,
    load,
    busy,
    refreshHint,
    fileScope,
    setFileScope,
    openFile,
    reveal,
    setReveal,
    locate,
    target,
  } = useHub()
  const tree = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(
    () => new Set(['group:项目档案', 'group:研发日报', 'group:研发日记']),
  )
  const groups = useMemo(() => (current ? projectFiles(r, current) : []), [current, r])
  const all = useMemo(() => repositoryTree(r.data.files), [r.data.files])
  const rows = fileScope === 'all' ? all : groups
  const active = route.startsWith('file:') ? route.slice(5) : ''
  useLayoutEffect(() => {
    if (tree.current) tree.current.scrollTop = 0
  }, [fileScope, current?.id])
  useLayoutEffect(() => {
    if (!reveal || mode !== 'files' || fileScope !== 'all') return
    const next = new Set(expanded)
    let prefix = ''
    for (const name of reveal.path.split('/').slice(0, -1)) {
      prefix = prefix ? prefix + '/' + name : name
      next.add(prefix)
    }
    if (next.size !== expanded.size) {
      setExpanded(next)
      return
    }
    tree.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    setReveal(undefined)
  }, [reveal, expanded, mode, fileScope, setReveal])
  function node(n: HubNode, depth: number): React.ReactNode {
    const dir = n.type === 'directory'
    const open = expanded.has(n.path)
    function toggle() {
      if (!dir) {
        openFile({ path: n.path, section: n.section })
        return
      }
      const next = new Set(expanded)
      if (open) next.delete(n.path)
      else next.add(n.path)
      setExpanded(next)
    }
    function keyDown(e: KeyboardEvent<HTMLDivElement>) {
      const items = Array.from(tree.current!.querySelectorAll<HTMLElement>('[role=treeitem]'))
      const i = items.indexOf(e.currentTarget)
      if (e.key === 'Enter' || e.key === ' ') toggle()
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
        items[i + (e.key === 'ArrowUp' ? -1 : 1)]?.focus()
      else if (e.key === 'ArrowLeft') {
        if (dir && open) toggle()
        else
          e.currentTarget.parentElement?.parentElement
            ?.closest('.file-tree-node')
            ?.querySelector<HTMLElement>('[role=treeitem]')
            ?.focus()
      } else if (e.key === 'ArrowRight' && dir) {
        if (!open) toggle()
        else items[i + 1]?.focus()
      } else return
      e.preventDefault()
      e.stopPropagation()
    }
    return (
      <div className="file-tree-node" key={JSON.stringify([n.path, n.section])}>
        <FileTreeRow
          node={{ ...n, expanded: open }}
          depth={depth}
          selected={active === n.path && (fileScope === 'all' || target?.section === n.section)}
          title={dir ? n.name : n.path + (n.section ? ' · ' + n.section : '')}
          onClick={toggle}
          onKeyDown={keyDown}
        >
          <span className="file-tree-name">{n.label ?? n.name}</span>
          {dir && fileScope === 'current' && <small>{n.children?.length}</small>}
        </FileTreeRow>
        {dir && open && (
          <div role="group" className="file-tree-children">
            {n.children?.map((x) => node(x, depth + 1))}
          </div>
        )}
      </div>
    )
  }
  return (
    <>
      <div hidden={mode !== 'files'} className="hub-explorer">
        <header>
          <FileTreeHeading />
          <span className="hub-grow" />
          <button
            aria-label="定位当前文件"
            title="在仓库中定位当前文件"
            disabled={!active}
            onClick={() => locate(active)}
          >
            ◎
          </button>
          <button
            aria-label="刷新文件树"
            title={'刷新文件树 · ' + refreshHint}
            disabled={busy}
            onClick={() => void load('refresh')}
          >
            <IconRefresh />
          </button>
          <button aria-label="全部折叠" title="全部折叠" onClick={() => setExpanded(new Set())}>
            ⊟
          </button>
        </header>
        <ScopeBar r={r} scope={fileScope} select={setFileScope} />
        <div className="hub-tree-body" role="tree" aria-label="汇总仓库文件" ref={tree}>
          {rows.map((n) => node(n, 0))}
          {!rows.length && (
            <div className="file-tree-empty-hint">
              {current ? '尚无关联资料' : '请先选择研发项目'}
            </div>
          )}
        </div>
      </div>
      <HubSearch r={r} groups={groups} />
    </>
  )
}
