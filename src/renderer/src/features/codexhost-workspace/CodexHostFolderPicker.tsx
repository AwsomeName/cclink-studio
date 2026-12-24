import React, { useEffect, useRef, useState } from 'react'
import type { CodexHostDirectory, CodexHostProjectList } from '@shared/codexhost-workspace'
import { remoteWorkspaceRef, workspaceRefKey, workspaceRefLabel } from '@shared/workspace-ref'
import {
  IconFolder,
  IconSearch,
  IconHome,
  IconClock,
  IconProjects,
  IconChevronRight,
  IconRefresh,
  IconMonitor,
} from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import {
  basenameOf,
  expandHomePath,
  shortenHomePath,
  parentPathOf,
} from './codexhost-workspace-picker-model'
import type { CodexHostProjectStepProps } from './CodexHostProjectStep'
import { CodexHostOpenErrorAlert } from './CodexHostOpeningOverlay'
import './codexhost-folder-picker.css'

type Props = Pick<
  CodexHostProjectStepProps,
  | 'machine'
  | 'busy'
  | 'searchQuery'
  | 'openError'
  | 'openKeys'
  | 'recentRefs'
  | 'onSearchChange'
  | 'onStartOpen'
  | 'onClose'
  | 'onOpenRemoteDevices'
> & {
  projects: CodexHostProjectList
  /** The clone form is shown in place; stay mounted to keep the browsing position. */
  cloning: boolean
  /** A new object asks to read this folder again after a clone attempt. */
  reload: { path: string } | null
  /** Drops the request, so that remounting after a refresh does not repeat it. */
  onReloadHandled: () => void
  /** `browsable` is false for a typed path outside the home folder. */
  onStartClone: (parent: string, browsable: boolean) => void
}
type Tab = 'browse' | 'recent' | 'known'
type Item = { path: string; name: string }
const tabs = [
  ['browse', '浏览目录', IconFolder],
  ['recent', '最近打开', IconClock],
  ['known', '已知项目', IconProjects],
] as const

export function CodexHostFolderPicker({
  projects,
  machine,
  busy,
  searchQuery,
  openError,
  openKeys,
  recentRefs,
  onSearchChange,
  onStartOpen,
  onClose,
  onOpenRemoteDevices,
  cloning,
  reload,
  onReloadHandled,
  onStartClone,
}: Props): React.ReactElement {
  const [tab, setTab] = useState<Tab>('known')
  const [folder, setFolder] = useState<CodexHostDirectory | null>(null)
  const [locations, setLocations] = useState<string[]>([])
  const [failure, setFailure] = useState<{ message: string; path: string; code: string } | null>(
    null,
  )
  const [reading, setReading] = useState(false)
  const [selected, setSelected] = useState<Item | null>(null)
  const [filter, setFilter] = useState('')
  const [editing, setEditing] = useState(false)
  const address = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const home = projects.homeDir?.replace(/\/+$/u, '')
  const locationLabel = projects.sharedFolder ? '共享目录' : '主目录'
  const available = !!home && projects.filesAvailable
  const current = tab === 'browse' ? folder?.path : undefined
  // Only normalize a leading home shortcut, never a full-width character in a project name.
  const input = searchQuery.trim().replace(/^[～〜](?=\/|$)/u, '~')
  const fromHome = input === '~' || input.startsWith('~/')
  const direct = input.startsWith('/') || fromHome
  const expanded = expandHomePath(input, home)
  const wrong = home?.startsWith('/Users/') ? home.replace('/Users/', '/User/') : undefined
  const suggestion =
    wrong && (input === wrong || input.startsWith(wrong + '/'))
      ? '~' + input.slice(wrong.length)
      : null
  const query = (filter || (!direct ? input : '')).trim().toLowerCase()
  const target = editing
    ? direct
      ? expanded
      : ''
    : selected?.path || (!query && (projects.sharedFolder || current !== home) ? current : '')
  const recent = recentRefs.flatMap((ref) =>
    ref.kind === 'remote' && ref.transport === 'codexhost' && ref.endpointId === machine.id
      ? [{ path: ref.path, name: workspaceRefLabel(ref) }]
      : [],
  )
  const items =
    tab === 'browse'
      ? (folder?.children ?? []).map((name) => ({ name, path: current + '/' + name }))
      : tab === 'recent'
        ? recent
        : projects.projects
  const visible = (rows: Item[]) =>
    rows.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        (tab !== 'browse' && item.path.toLowerCase().includes(query)),
    )
  const pinned = tab === 'known' ? visible(recent.slice(0, 5)) : []
  const rows = visible(items)
  const inHome = (path: string) => !!home && (path === home || path.startsWith(home + '/'))
  const crumbs = current && home ? current.slice(home.length).split('/').filter(Boolean) : []
  const canEdit = !busy && !reading
  const cloneParent =
    available && !projects.sharedFolder
      ? editing
        ? direct
          ? expanded
          : undefined
        : current
          ? (selected?.path ?? current)
          : undefined
      : undefined
  const latestBrowse = useRef(browse)
  useEffect(() => {
    latestBrowse.current = browse
  })
  useEffect(() => {
    if (!reload) return
    onReloadHandled()
    void latestBrowse.current(reload.path)
  }, [reload, onReloadHandled])
  useEffect(() => {
    const api = window.cclinkStudio.codexHostWorkspace
    return () => {
      request.current++
      void api.closeDirectories().catch(() => {})
    }
  }, [machine.id])
  function clear(next = '') {
    request.current++
    setReading(false)
    setSelected(null)
    setFilter('')
    setEditing(false)
    setFailure(null)
    onSearchChange(next)
  }
  useEscapeDismiss(
    !busy && !cloning && !!(editing || selected || openError || failure || filter || reading),
    () => clear(current),
  )
  async function browse(path: string) {
    if (!available || busy) return
    const seq = ++request.current
    setReading(true)
    setFailure(null)
    setSelected(null)
    onSearchChange(path)
    setEditing(true)
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.directories({
        machineId: machine.id,
        path,
      })
      if (seq !== request.current) return
      if (!result.success) {
        setFailure({ ...result.error, path })
        return
      }
      const value = result.value
      if (value.path === home)
        setLocations(value.children.filter((n) => n === 'Desktop' || n === 'Documents'))
      setFolder(value)
      setTab('browse')
      clear(value.path)
    } catch {
      if (seq === request.current)
        setFailure({ path, code: 'REMOTE_ERROR', message: '目录读取失败，请重试。' })
    } finally {
      if (seq === request.current) setReading(false)
    }
  }
  function pick(item: Item) {
    setSelected(item)
    setEditing(false)
    setFailure(null)
    onSearchChange(item.path)
  }
  function renderRows(entries: Item[]) {
    return entries.map((item) => {
      const { path, name } = item
      const key = workspaceRefKey(
        remoteWorkspaceRef({ endpointId: machine.id, workspaceId: path, path }, 'codexhost'),
      )
      const enter = available && inHome(path)
      return (
        <div key={path} className="chf-row">
          <button
            type="button"
            className="chs-picker-row"
            disabled={!canEdit}
            title={path}
            aria-pressed={selected?.path === path}
            onClick={() => pick(item)}
            onDoubleClick={() => (enter ? void browse(path) : onStartOpen(path, name))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                onStartOpen(path, name)
              }
              if (event.key === 'ArrowRight' && enter) {
                event.preventDefault()
                void browse(path)
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const el = event.currentTarget
                const siblings = Array.from(
                  el.closest('.chf-list')!.querySelectorAll<HTMLButtonElement>('.chs-picker-row'),
                )
                const next = siblings[siblings.indexOf(el) + (event.key === 'ArrowDown' ? 1 : -1)]
                next?.focus()
                next?.click()
              }
            }}
          >
            <IconFolder size={16} />
            <span className="chs-picker-row-main">
              <strong>{name}</strong>
              {tab !== 'browse' && <small>{shortenHomePath(path, home)}</small>}
            </span>
            {key && openKeys.has(key) && <em className="chs-picker-tag">已打开</em>}
          </button>
          {enter && (
            <button
              type="button"
              className="chs-picker-icon-btn"
              disabled={!canEdit}
              title={'进入 ' + name}
              aria-label={'进入 ' + name}
              onClick={() => void browse(path)}
            >
              <IconChevronRight size={15} />
            </button>
          )}
        </div>
      )
    })
  }
  const showParent =
    !!openError && openError.code === 'WORKSPACE_NOT_FOUND' && inHome(parentPathOf(expanded))
  return (
    <div
      className="chf"
      hidden={cloning}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
          e.preventDefault()
          address.current?.select()
        }
      }}
    >
      <div className="chs-picker-search-bar">
        <div className="chs-picker-search-wrap">
          <IconSearch size={14} className="chs-picker-search-icon" />
          <input
            ref={address}
            aria-label="搜索项目名或粘贴路径"
            value={searchQuery}
            spellCheck={false}
            placeholder={
              projects.sharedFolder
                ? '搜索项目名，或输入共享目录下的路径，如 ~/my-app'
                : '搜索项目名，或输入远端路径，如 ~/Desktop/my-app'
            }
            disabled={busy}
            onChange={(e) => {
              clear(e.target.value)
              setEditing(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && direct && canEdit) {
                e.preventDefault()
                if (suggestion) return
                onStartOpen(expanded, selected?.name)
              }
            }}
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="清空搜索"
              disabled={busy}
              className="chs-picker-search-clear"
              onClick={() => {
                clear()
                setEditing(true)
                address.current?.focus()
              }}
            >
              ✕
            </button>
          )}
        </div>
        <button
          type="button"
          className="chs-picker-secondary-btn compact"
          disabled={!canEdit || !available || !direct}
          onClick={() => void browse(expanded)}
        >
          前往
        </button>
      </div>
      {available && fromHome && (
        <div className="chs-picker-callout" role="status">
          远端{locationLabel}路径为 <code>{home}</code>。点「前往」浏览，按回车检查并打开。
        </div>
      )}
      {!available && (
        <div className="chs-picker-callout warn">
          {projects.filesAvailable
            ? '远端未提供主目录，请选择已知项目或输入完整路径。'
            : '远端文件服务不可用，暂时无法打开新项目。恢复后请刷新。'}
        </div>
      )}
      {suggestion && (
        <div className="chs-picker-callout warn" role="alert">
          远端{locationLabel}是 {home}，输入的 /User 少了一个 s。
          <button
            type="button"
            disabled={!canEdit}
            className="chs-picker-link-btn"
            onClick={() => {
              const path = expandHomePath(suggestion, home)
              clear(path)
              setEditing(true)
              onStartOpen(path)
            }}
          >
            使用 {suggestion} 打开
          </button>
        </div>
      )}
      {openError && (
        <CodexHostOpenErrorAlert
          openError={showParent ? { ...openError, parentDir: parentPathOf(expanded) } : openError}
          busy={busy}
          onStartOpen={onStartOpen}
          onOpenRemoteDevices={onOpenRemoteDevices}
          onBrowse={
            available && inHome(openError.parentDir ?? parentPathOf(expanded)) ? browse : undefined
          }
        />
      )}
      {failure && (
        <div role="alert" className="chs-picker-callout warn">
          {failure.message}
          <div className="chs-picker-error-buttons">
            <button
              type="button"
              className="chs-picker-link-btn"
              onClick={() => void browse(failure.path)}
            >
              重试
            </button>
            {inHome(parentPathOf(failure.path)) && (
              <button
                type="button"
                className="chs-picker-link-btn"
                onClick={() => void browse(parentPathOf(failure.path))}
              >
                查看上一级目录
              </button>
            )}
            {['AUTH_FAILED', 'LOCAL_TOKEN_REJECTED', 'auth', 'local-token-rejected'].includes(
              failure.code,
            ) && (
              <button type="button" className="chs-picker-link-btn" onClick={onOpenRemoteDevices}>
                更新连接
              </button>
            )}
          </div>
        </div>
      )}
      <div className="chf-body">
        <nav>
          {tabs.map(([key, title, Icon]) => (
            <button
              type="button"
              key={key}
              aria-pressed={key === tab}
              disabled={busy || (key === 'browse' && !available)}
              onClick={() => {
                if (key === 'browse') void browse(folder?.path ?? home!)
                else {
                  clear()
                  setTab(key)
                }
              }}
            >
              <Icon size={15} />
              {title}
            </button>
          ))}
          {available && (
            <>
              <small>{projects.sharedFolder ? '仅限授权范围' : '远端位置'}</small>
              <button type="button" disabled={busy} onClick={() => void browse(home)}>
                <IconHome size={15} />
                {locationLabel}
              </button>
              {locations.map((name) => (
                <button
                  type="button"
                  key={name}
                  disabled={busy}
                  onClick={() => void browse(home + '/' + name)}
                >
                  {name === 'Desktop' ? <IconMonitor size={15} /> : <IconFolder size={15} />}
                  {name}
                </button>
              ))}
            </>
          )}
        </nav>
        <section>
          <div className="chf-tools">
            <div className="chf-crumbs">
              {current && home ? (
                <>
                  <button type="button" disabled={busy} onClick={() => void browse(home)}>
                    <IconHome size={13} />
                    {locationLabel}
                  </button>
                  {crumbs.map((name, i) => (
                    <React.Fragment key={i}>
                      <IconChevronRight size={12} />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void browse(home + '/' + crumbs.slice(0, i + 1).join('/'))}
                      >
                        {name}
                      </button>
                    </React.Fragment>
                  ))}
                  <button
                    type="button"
                    aria-label="刷新当前目录"
                    disabled={!canEdit}
                    onClick={() => void browse(current)}
                  >
                    <IconRefresh size={13} />
                  </button>
                </>
              ) : tab === 'recent' ? (
                '最近打开'
              ) : (
                '已知项目'
              )}
            </div>
            <input
              type="search"
              aria-label="筛选列表"
              disabled={!canEdit}
              placeholder={current ? '筛选当前目录' : '搜索项目'}
              value={filter}
              onChange={(e) => {
                clear(current)
                setFilter(e.target.value)
              }}
            />
          </div>
          <div className="chf-list" key={current ?? tab} aria-busy={reading}>
            {reading && <div role="status">正在读取远端目录…</div>}
            {pinned.length > 0 && (
              <div className="chs-picker-section">
                <div className="workspace-open-section-title">最近在 Studio 打开</div>
                {renderRows(pinned)}
              </div>
            )}
            <div className="chs-picker-section">
              {tab === 'known' && (
                <div className="workspace-open-section-title">
                  这台电脑上的项目（{rows.length}）
                </div>
              )}
              {renderRows(rows)}
              {folder?.truncated && current && (
                <small>远端只返回了部分目录，可输入完整路径重试。</small>
              )}
              {!rows.length && !pinned.length && !reading && (
                <div className="chf-empty">
                  {query
                    ? '没有匹配项'
                    : current
                      ? '没有子文件夹，可直接打开当前目录。'
                      : '还没有项目记录，请浏览目录或输入完整路径。'}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
      <footer>
        <span title={target || ''}>
          {editing && direct
            ? '回车检查并打开，Esc 恢复原位置'
            : selected
              ? shortenHomePath(selected.path, home)
              : current
                ? '单击选中，双击或点右箭头进入目录'
                : '选择项目，或点「浏览目录」查找其他文件夹'}
        </span>
        <button
          type="button"
          className="chs-picker-secondary-btn"
          onClick={onClose}
          disabled={busy}
        >
          取消
        </button>
        {projects.firstClone && !projects.sharedFolder && (
          <button
            type="button"
            className="chs-picker-secondary-btn"
            title={cloneParent ? '克隆到 ' + cloneParent : '请先浏览目录，选择要克隆到的父目录'}
            disabled={!canEdit || !cloneParent}
            onClick={() => cloneParent && onStartClone(cloneParent, inHome(cloneParent))}
          >
            从 Git 克隆
          </button>
        )}
        <button
          type="button"
          className="chs-picker-primary-btn chf-open"
          title={target || ''}
          disabled={!canEdit || !target || !projects.filesAvailable}
          onClick={() => target && onStartOpen(target, selected?.name)}
        >
          <span>
            {editing && direct
              ? suggestion
                ? '按原路径打开'
                : '检查并打开'
              : target
                ? '打开“' + (selected?.name ?? basenameOf(target)) + '”'
                : '打开项目'}
          </span>
        </button>
      </footer>
    </div>
  )
}
