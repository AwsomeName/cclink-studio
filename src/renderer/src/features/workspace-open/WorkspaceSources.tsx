import { useEffect, useRef, useState } from 'react'
import type { WorkspaceEntry } from '@shared/ipc/workspace-state'
import { remoteWorkspaceSubtitle, workspaceRefKey } from '@shared/workspace-ref'
import {
  IconClock,
  IconFolder,
  IconPlus,
  IconMonitor,
  IconSearch,
  IconClose,
  IconChevronRight,
  IconBranch,
  IconList,
  IconArrowLeft,
} from '../../components/common/Icons'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { remoteProjectName } from './project-name'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { saveRecentWorkspaceFallback } from '../../utils/workspace-paths'
import {
  beginWorkspaceRuntimeTransition,
  cancelWorkspaceRuntimeTransition,
} from '../../utils/workspace-transition'
import { cleanMachineDisplayName } from '../codexhost-workspace/CodexHostWorkspacePicker'
import { typeIcons } from './WorkspaceCreationForm'
import { beginLocalWorkspaceOpen } from './local-workspace-open'
import { openWorkspaceRef, pickLocalWorkspace } from './workspace-open-controller'
import { useWorkspaceOpenStore } from './workspace-open-store'

function openedLabel(time?: number) {
  if (!time) return ''
  const minutes = Math.floor((Date.now() - time) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  return new Date(time).toLocaleDateString()
}

interface Recovery {
  path: string
  candidate?: string
  expected?: string
  matched?: boolean
}
export function WorkspaceSources({
  onBusy,
}: {
  onBusy: (value: boolean) => void
}): React.ReactElement {
  const { show, close, initialRecoveryPath } = useWorkspaceOpenStore()
  const refs = useOpenProjectsStore((s) => s.recentWorkspaceRefs)
  const remoteNames = useOpenProjectsStore((s) => s.remoteProjectNames)
  const times = useOpenProjectsStore((s) => s.openedAt)
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const [details, setDetails] = useState<Record<string, WorkspaceEntry | null>>({})
  const [search, setSearch] = useState<string | null>(null)
  const [recovery, setRecovery] = useState<Recovery | null>(() =>
    initialRecoveryPath ? { path: initialRecoveryPath } : null,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<{ generation: number; requestId: string } | null>(null)
  const api = window.cclinkStudio.workspaceState
  useEffect(() => {
    if (initialRecoveryPath) setRecovery({ path: initialRecoveryPath })
  }, [initialRecoveryPath])
  useEffect(() => {
    let alive = true
    for (const ref of refs) {
      if (ref.kind === 'local')
        void api
          .inspectWorkspaceEntry(ref.path)
          .then((value) => {
            if (alive) setDetails((current) => ({ ...current, [ref.path]: value }))
          })
          .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [refs, api])
  useEffect(
    () => () => {
      const op = pending.current
      if (op) {
        cancelWorkspaceRuntimeTransition(op.generation)
        void window.cclinkStudio.cclink
          .cancelOpenWorkspace({ requestId: op.requestId })
          .catch(() => {})
      }
    },
    [],
  )
  const back = () => {
    if (busy) return
    if (recovery?.candidate) setRecovery({ path: recovery.path })
    else if (recovery) setRecovery(null)
    else setSearch(null)
    setError('')
  }
  useEscapeDismiss(!!recovery || search !== null, back)
  async function run(action: () => Promise<void>, remote = false) {
    if (busy) return
    setBusy(true)
    onBusy(!remote)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }
  const openRecent = async (ref: (typeof refs)[number]) => {
    if (workspaceRefKey(active) === workspaceRefKey(ref)) return close()
    if (ref.kind === 'local') {
      const request = beginLocalWorkspaceOpen()
      const entry = await api.inspectWorkspaceEntry(ref.path)
      request.assertPending()
      if (entry === null) {
        setRecovery({ path: ref.path })
        return
      }
      await request.open(ref.path)
    } else {
      const op = { generation: beginWorkspaceRuntimeTransition(), requestId: crypto.randomUUID() }
      pending.current = op
      try {
        await openWorkspaceRef(ref, { generation: op.generation, remoteRequestId: op.requestId })
      } finally {
        pending.current = null
      }
    }
    close()
  }
  const locate = async (path: string) => {
    const result = await window.cclinkStudio.dialog.showOpenDialog({
      selectDirectory: true,
      title: '选择移动后的项目文件夹',
    })
    if (result.canceled || !result.filePaths[0]) return
    const resolved = await api.resolveLocalWorkspace(result.filePaths[0])
    if (!resolved.valid || !resolved.workspacePath) throw Error(resolved.error || '目录不可访问')
    const candidate = resolved.workspacePath
    if (candidate === path) throw Error('请重新打开原目录，或选择移动后的目录。')
    const known = await api.listLocalWorkspaces(getWorkspaceStateOwnerKey())
    const expected = known.find((item) => item.workspacePath === path)?.projectId || undefined
    const entry = await api.inspectWorkspaceEntry(candidate)
    if (!entry) throw Error('所选文件夹已不存在。')
    setRecovery({ path, candidate, expected, matched: !!expected && expected === entry.projectId })
  }
  const restore = async ({ path, candidate, matched, expected }: Recovery) => {
    if (!candidate) return
    const request = beginLocalWorkspaceOpen()
    if (
      matched &&
      (!expected ||
        (await api.inspectWorkspaceEntry(candidate))?.projectId !== expected ||
        (await api.inspectWorkspaceEntry(path)) !== null)
    )
      throw Error('项目位置或身份已变化，请返回重新选择。')
    const alreadyActive = active.kind === 'local' && active.path === candidate
    let assertCurrent: () => void = request.assertPending
    if (!alreadyActive) {
      assertCurrent = (await request.open(candidate)).assertCurrent
    }
    if (matched && expected) {
      if ((await api.inspectWorkspaceEntry(candidate))?.projectId !== expected)
        throw Error('项目身份已变化，保留原记录。')
      assertCurrent()
      useOpenProjectsStore.getState().replaceMovedWorkspace(path, candidate)
      const recentWorkspacePaths = useFsStore
        .getState()
        .recentWorkspacePaths.filter((p) => p !== path)
      useFsStore.setState({ recentWorkspacePaths })
      saveRecentWorkspaceFallback(recentWorkspacePaths)
      await window.cclinkStudio.settings.set({ recentWorkspacePaths }).catch(() => {})
    }
    assertCurrent()
    close()
  }
  const problem = error && (
    <div role="alert" className="workspace-open-error">
      {error}
    </div>
  )
  if (recovery)
    return (
      <div className="wo-recover">
        <button className="wo-link" autoFocus disabled={busy} onClick={back}>
          <IconArrowLeft size={14} />
          返回
        </button>
        <h3>
          {!recovery.candidate
            ? '重新定位项目'
            : recovery.matched
              ? '项目身份匹配'
              : '未匹配到原项目身份'}
        </h3>
        <p>找不到原文件夹 {recovery.path}。历史记录会保留。</p>
        {recovery.candidate && (
          <div className="wo-preview">
            {recovery.candidate}
            <small>
              {recovery.matched
                ? '打开后更新原项目位置。'
                : '可以单独打开，原有记录和会话继续保留。'}
            </small>
          </div>
        )}
        {problem}
        <div className="wo-actions">
          <button disabled={busy} onClick={() => void run(() => locate(recovery.path))}>
            {recovery.candidate ? '重新选择' : '选择文件夹…'}
          </button>
          {recovery.candidate && (
            <button
              className="wo-primary"
              disabled={busy}
              onClick={() => void run(() => restore(recovery))}
            >
              {recovery.matched ? '更新位置并打开' : '作为独立项目打开'}
            </button>
          )}
        </div>
      </div>
    )
  const rows = refs
    .map((ref) => {
      const data = ref.kind === 'local' ? details[ref.path] : undefined
      const key = workspaceRefKey(ref)!
      const title = data?.name || remoteProjectName(ref, remoteNames)
      const path =
        ref.kind === 'local'
          ? ref.path
          : remoteWorkspaceSubtitle(
              ref.transport === 'codexhost' && ref.endpointName
                ? { ...ref, endpointName: cleanMachineDisplayName(ref.endpointName) }
                : ref,
            ) +
            ' · ' +
            ref.path
      const current = key === workspaceRefKey(active)
      return {
        key,
        ref,
        title,
        path,
        displayPath: data?.displayPath ?? path,
        LocalIcon: typeIcons[data?.type ?? 'general'],
        current,
        missing: data === null,
      }
    })
    .filter((item) =>
      (item.title + ' ' + item.path + ' ' + item.displayPath)
        .toLowerCase()
        .includes(search?.trim().toLowerCase() || ''),
    )
    .slice(0, search === null ? 5 : refs.length)
  return (
    <>
      <div className="wo-main">
        <div className="wo-hero">
          <button
            className="workspace-open-source-card"
            disabled={busy}
            aria-label="打开文件夹 · 从本地文件夹打开已有项目"
            onClick={() =>
              void run(async () => {
                if (await pickLocalWorkspace()) close()
                else setError(useFsStore.getState().error || '')
              })
            }
          >
            <IconFolder size={27} />
            <span>
              <strong>打开文件夹</strong>
              <small>使用已有文件夹</small>
            </span>
            <IconChevronRight size={14} />
          </button>
          <button
            className="workspace-open-source-card"
            aria-label="新建项目…"
            disabled={busy}
            onClick={() => show('create')}
          >
            <IconPlus size={27} />
            <span>
              <strong>新建项目</strong>
              <small>创建一个新文件夹</small>
            </span>
            <IconChevronRight size={14} />
          </button>
        </div>
        {problem}
        {!!refs.length && (
          <>
            <div className="wo-search">
              {search === null ? (
                <>
                  <IconClock size={14} />
                  <span>最近打开</span>
                  <button aria-label="搜索最近项目" onClick={() => setSearch('')}>
                    <IconSearch size={15} />
                  </button>
                </>
              ) : (
                <>
                  <input
                    autoFocus
                    placeholder="搜索项目名称或路径"
                    aria-label="搜索项目"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && rows[0])
                        void run(() => openRecent(rows[0]!.ref), rows[0].ref.kind === 'remote')
                    }}
                  />
                  <button aria-label="关闭搜索" onClick={back}>
                    <IconClose size={14} />
                  </button>
                </>
              )}
            </div>
            <div className="workspace-open-recent">
              {rows.map(({ key, ref, title, path, displayPath, LocalIcon, current, missing }) => (
                <button
                  key={key}
                  disabled={busy}
                  title={path}
                  onClick={() => void run(() => openRecent(ref), ref.kind === 'remote')}
                >
                  {ref.kind === 'remote' ? (
                    <RemoteHostIcon host={ref} size={18} />
                  ) : (
                    <LocalIcon size={18} />
                  )}
                  <span>
                    <strong>{title}</strong>
                    <small>{displayPath}</small>
                  </span>
                  {current ? (
                    <em>当前</em>
                  ) : missing ? (
                    <em className="wo-warning">重新定位</em>
                  ) : (
                    <small>{openedLabel(times[key])}</small>
                  )}
                </button>
              ))}
              {!rows.length && <small>没找到匹配的项目</small>}
            </div>
          </>
        )}
      </div>
      <div className="wo-actions wo-links">
        <button
          disabled={busy}
          onClick={() => show('git')}
          aria-label="从 Git 下载 · 从 GitHub 下载项目"
        >
          <IconBranch size={16} />从 Git 下载
        </button>
        <button disabled={busy} onClick={() => show('devices')}>
          <IconMonitor size={16} />
          远程项目
        </button>
        <button disabled={busy} onClick={() => show('more')}>
          <IconList size={16} />
          更多方式
        </button>
      </div>
    </>
  )
}
