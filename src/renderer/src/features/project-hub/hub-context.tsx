import {
  ensureProjectConversation,
  bindUnassignedConversations,
} from '../agent-conversations/project-conversations'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeTabs } from '@shared/project-home-v2'
import { usePanorama } from './use-panorama'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { offlineHubSnapshot, type HubAction, type HubOverview } from '@shared/project-hub'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { fileOwner, type FileTarget, type FileScope } from './hub-files'
import { useAppPageStore } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { pageName, buildResearch, changePath, type Member } from './research-model'
import type { ProjectCategory } from './project-filters'

function readHidden(key: string): Record<string, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    /* Storage may be disabled. */
  }
  return {}
}

export const projectTabs = homeTabs
export type ProjectTab = (typeof projectTabs)[number]
export type ProjectFocus = ProjectTab | 'done' | 'todo' | 'risk' | 'daily' | 'releases'

function useProjectFilters() {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'todo' | 'risk' | 'archived' | 'hidden'>('all')
  function clear() {
    setSearch('')
    setFilter('all')
  }
  return { search, setSearch, filter, setFilter, clear }
}

function useHubState(active: boolean) {
  const [data, setData] = useState<HubOverview | null>(null)
  const [pending, setPending] = useState<HubAction | null>('read')
  const busy = pending !== null
  const syncing =
    pending === 'sync' ||
    (pending === 'read' && !!data?.repository) ||
    (pending !== null && typeof pending === 'object')
  const [error, setError] = useState('')
  const [sourcesPath, setSourcesPath] = useState<string[]>()
  const activePath = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.hubPath)
  const lastPage = useRef(['home'])
  const path = activePath ?? lastPage.current
  const scrollPositions = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    if (activePath) lastPage.current = activePath
  }, [activePath])
  const [scope, setScope] = useState('auto')
  const mode = useUIStore((s) => s.hubPanel)
  const setMode = useUIStore((s) => s.setHubPanel)
  const [fileScope, setFileScope] = useState<FileScope>('all')
  const [target, setTarget] = useState<FileTarget>()
  const [reveal, setReveal] = useState<{ path: string }>()
  const [references, setReferences] = useState<Record<string, string[]>>({})
  const [preview, setPreview] = useState(false)
  const projects = useProjectFilters()
  const overview = useProjectFilters()
  const [category, setCategory] = useState<ProjectCategory>({ kind: 'all' })
  const [focus, setFocus] = useState<ProjectFocus>('项目概览')
  const request = useRef(0)
  const configured = useFixedSpacesStore((s) => s.spaces?.hubRepository ?? s.spaces?.hubDirectory)
  const source = data ? (data.repository ?? data.directory) : configured
  const workspace = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  // Switch the shared Workbench synchronously, before the next openTab in the same event.
  const tabScope = 'hub:' + JSON.stringify([workspace, source])
  const currentScope = useRef(tabScope)
  useLayoutEffect(() => {
    currentScope.current = tabScope
    const before = useTabStore.getState()
    const opened = before.getActiveTab()
    before.selectScope(active ? tabScope : undefined)
    // The first read can finish after the user has opened the project document. Its scope
    // changes then, so take the document along instead of falling back to the overview.
    const unread = 'hub:' + JSON.stringify([workspace, undefined])
    if (!active || !source || before.tabScope !== unread) return
    if (!opened?.hubPath || !['journal', 'reporting'].includes(opened.hubPath.at(-1) ?? '')) return
    before.openTab({
      type: 'project-hub',
      title: opened.title,
      icon: opened.icon,
      hubPath: opened.hubPath,
    })
    before.closeTab(opened.id)
  }, [active, workspace, source, tabScope])
  useLayoutEffect(() => {
    if (!active) return
    useAppPageStore.setState({ hubSource: source })
    // Keep the common selection correct even when both conversation panels are collapsed.
    const ref = useWorkspaceStore.getState().activeWorkspaceRef
    if (source) bindUnassignedConversations(ref, source)
    ensureProjectConversation(
      ref,
      source,
      source ? '研发总览 · ' + (data?.catalog?.title ?? data?.repository ?? '本机') : undefined,
    )
    return () => useAppPageStore.setState({ hubSource: undefined })
  }, [active, source, workspace])
  const research = useMemo(() => (data ? buildResearch(data) : null), [data])
  // Only the project document opens a day. The overview never creates one.
  const panorama = usePanorama(
    research,
    active && activePath?.at(-1) === 'journal' && sourcesPath !== activePath,
    busy,
  )
  useLayoutEffect(() => {
    if (!research || category.kind !== 'product') return
    if (research.groups.some((g) => !category.id || g.id === category.id)) return
    const available = research.groups.length > 0
    setCategory({ kind: available ? 'product' : 'all' })
    useToastStore
      .getState()
      .show(
        available ? '所选产品已移除，已显示全部产品。' : '暂无产品档案，已显示全部类别。',
        'info',
      )
  }, [research, category])
  const key = 'studio.project-board.hidden.' + source
  const [revision, update] = useState(0)
  const personal = useMemo(() => readHidden(key), [key, revision])
  const hidden = (p: Member) => p.archived || personal[p.id] === true
  function navigate(next: string[]) {
    const route = next.at(-1)!
    // Restoring workspace tabs clears the scope, and Hub pages cannot open without one.
    if (active) useTabStore.getState().selectScope(currentScope.current)
    useTabStore.getState().openTab({
      type: route === 'home' ? 'workspace-home' : 'project-hub',
      title:
        route === 'reporting'
          ? '每日汇报'
          : research
            ? pageName(research, route)
            : route === 'journal'
              ? '项目'
              : '研发总览',
      icon: '⌂',
      hubPath: next,
    })
    setTarget(undefined)
    setSourcesPath(undefined)
  }
  function setShow(visible: boolean) {
    if (visible && !activePath) navigate(path)
    setSourcesPath(visible ? useTabStore.getState().getActiveTab()?.hubPath : undefined)
  }
  const reportRequested = useAppPageStore((s) => s.hubReportTarget)
  const [reportTarget, setReportTarget] = useState<string>()
  useLayoutEffect(() => {
    if (!active || !reportRequested) return
    setReportTarget(reportRequested)
    navigate(['home', 'reporting'])
    useAppPageStore.setState({ hubReportTarget: undefined })
  }, [active, reportRequested])
  const settingsRequested = useAppPageStore((s) => s.hubSettingsRequested)
  useLayoutEffect(() => {
    if (!settingsRequested) return
    if (active) setShow(true)
    useAppPageStore.setState({ hubSettingsRequested: false })
  }, [active, settingsRequested])
  const route = path.at(-1)!
  useEffect(() => {
    if (!data || !route.startsWith('file:reports/')) return
    const file = route.slice(5)
    if (
      data.documents[file] !== undefined ||
      !data.files.includes(file) ||
      !/^reports\/[^/]+\/\d{4}-\d{2}-\d{2}\.md$/.test(file)
    )
      return
    let live = true
    void window.cclinkStudio.workspaceState
      .hubDocument({ readAt: data.readAt, path: file })
      .then((body) => {
        if (live && body !== null)
          setData((current) =>
            current === data
              ? { ...current, documents: { ...current.documents, [file]: body } }
              : current,
          )
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [route, data])
  useLayoutEffect(() => {
    if (!research || !activePath) return
    const valid = path.filter((entry) => {
      const id = entry.slice(entry.indexOf(':') + 1)
      if (entry.startsWith('product:')) return research.groups.some((g) => g.id === id)
      if (entry.startsWith('project:')) return research.projects.some((p) => p.id === id)
      if (entry.startsWith('file:')) return research.data.files.includes(id)
      if (entry.startsWith('change:')) return research.data.changes.some((c) => c.id === id)
      return true
    })
    if (valid.length === path.length) return
    const removed = useTabStore.getState().getActiveTab()
    if (removed?.hubPath !== path) return
    navigate(valid.length ? valid : ['home'])
    if (valid.at(-1) !== route) {
      useTabStore.getState().closeTab(removed.id)
      useToastStore.getState().show('当前内容已移除，已返回上级页面。', 'info')
    }
  }, [research, path, route, activePath])
  const origin = path.findLast((x) => !x.startsWith('file:') && !x.startsWith('change:'))
  const currentId = origin?.startsWith('project:')
    ? origin.slice(8)
    : research?.groups.find((g) => 'product:' + g.id === origin)?.status.owner
  const current = research?.projects.find((p) => p.id === currentId)
  function openSidebar() {
    const ui = useUIStore.getState()
    if (!ui.sidebarVisible) ui.toggleSidebar()
    setMode('files')
  }
  function browse(id: string) {
    if (route !== 'project:' + id) go('project:' + id)
    setFileScope('current')
    setReveal(undefined)
    openSidebar()
  }
  function locate(path: string) {
    setFileScope('all')
    setReveal({ path })
    openSidebar()
  }
  function openFile(next: FileTarget, from: FileScope = fileScope) {
    if (!data?.files.includes(next.path)) return
    const dest = 'file:' + next.path
    let base = route.startsWith('file:') ? path.slice(0, -1) : path
    const owner = research && from === 'all' ? fileOwner(research, next.path) : undefined
    if (owner && owner !== origin) {
      const previous = base.indexOf(owner)
      base = previous >= 0 ? base.slice(0, previous + 1) : [...base, owner]
      if (owner.startsWith('project:')) setFocus('项目概览')
    }
    navigate([...base.slice(-19), dest])
    setTarget(next)
  }
  function go(dest: string, initial: ProjectFocus = '项目概览') {
    // Dashboard evidence keeps the structured change view. The explorer opens the file itself.
    if (dest.startsWith('file:changes/')) {
      const change = data?.changes.find((c) => 'file:' + changePath(c.id) === dest)
      if (change) dest = 'change:' + change.id
    }
    if (dest === 'journal') {
      if (panorama.panel !== 'rules') void panorama.setPanel('doc')
      navigate(['home', dest])
      return
    }
    if (dest.startsWith('project:')) setFocus(initial)
    if (/^(product|project):/.test(dest)) setFileScope('current')
    const index = path.indexOf(dest)
    navigate(index >= 0 ? path.slice(0, index + 1) : [...path.slice(-19), dest])
  }
  function back() {
    navigate(path.length > 1 ? path.slice(0, -1) : ['home'])
  }
  function move(p: Member) {
    if (p.archived) return
    try {
      localStorage.setItem(key, JSON.stringify({ ...personal, [p.id]: !hidden(p) }))
    } catch {
      useToastStore.getState().show('无法保存本机隐藏偏好', 'error')
      return
    }
    update((n) => n + 1)
    const fromOverview = path.at(-2) === 'home'
    const list = fromOverview ? overview : projects
    list.setFilter('all')
    go(fromOverview ? 'home' : 'projects')
    useToastStore.getState().show(p.name + (hidden(p) ? ' 已恢复' : ' 已在本机隐藏'), 'info')
  }
  async function load(action: HubAction, automatic = false) {
    const id = ++request.current
    setPending(action)
    setError('')
    try {
      const next = await window.cclinkStudio.workspaceState.hubOverview(action)
      if (id !== request.current || !next) return
      const switched = (next.repository ?? next.directory) !== source
      if (switched || next.revision !== data?.revision) {
        setReferences({})
      } else if (!next.revision) {
        // A local read has no commit ID. Preserve only unchanged citations when returning.
        setReferences((prev) =>
          Object.fromEntries(
            Object.entries(prev).map(([id, files]) => [
              id,
              files.filter(
                (file) =>
                  next.documents[file] !== undefined &&
                  next.documents[file] === data?.documents[file],
              ),
            ]),
          ),
        )
      }
      // Keep the preview visible on refresh so changes in membership are immediately auditable.
      if (switched) {
        setPreview(false)
        setCategory({ kind: 'all' })
        overview.clear()
        projects.clear()
        scrollPositions.current.clear()
      }
      setData(next)
      if (action === 'read' && next.offline) {
        await load('sync', true)
        return
      }
      if (action === 'sync') {
        if (next.offline) setError('同步失败。' + next.issues[0])
        else if (!automatic)
          useToastStore
            .getState()
            .show(next.revision === data?.revision ? '已是最新' : '同步完成', 'success')
      } else if (action === 'refresh') {
        useToastStore
          .getState()
          .show(
            next.repository
              ? panorama.rollup.path
                ? '已刷新本机快照，正在检查新汇报'
                : '已刷新本机快照，未联网'
              : '已刷新本机目录',
            'info',
          )
      }
      if (action === 'choose' || typeof action === 'object') {
        navigate(['home'])
        setMode('workspace-home')
        setFileScope('all')
        setReveal(undefined)
        setScope('auto')
      }
    } catch (e) {
      if (id !== request.current) return
      const message = (e instanceof Error ? e.message : String(e)).replace(
        /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
        '',
      )
      if (action === 'sync' || (action === 'read' && data?.repository)) {
        // With no usable cache the main process cannot return a replacement snapshot.
        setData((current) => (current?.repository ? offlineHubSnapshot(current, message) : current))
        setError('同步失败。' + message)
      } else setError(message)
    } finally {
      if (id === request.current) setPending(null)
    }
  }
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => void load('read'), 0)
    return () => {
      clearTimeout(timer)
      request.current++
    }
  }, [active])
  return {
    panorama,
    source,
    research,
    busy,
    syncing,
    refreshHint: data?.repository ? '仅读取本机快照' : '仅读取本机目录',
    error,
    setError,
    load,
    go,
    back,
    path,
    route,
    scrollPositions,
    reportTarget,
    sourcesPath,
    setShow,
    scope,
    setScope,
    mode,
    setMode,
    fileScope,
    setFileScope,
    current,
    target,
    reveal,
    setReveal,
    browse,
    locate,
    openFile,
    references,
    setReferences,
    preview,
    setPreview,
    projects,
    overview,
    category,
    setCategory,
    focus,
    setFocus,
    hidden,
    move,
  }
}
const Context = createContext<ReturnType<typeof useHubState> | null>(null)
export function HubProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const state = useHubState(active)
  return <Context.Provider value={state}>{children}</Context.Provider>
}
export function HubPage({ path, children }: { path: string[]; children: ReactNode }) {
  const state = useHub()
  return (
    <Context.Provider value={{ ...state, path, route: path.at(-1)! }}>{children}</Context.Provider>
  )
}
export function useHub() {
  const hub = useContext(Context)
  if (!hub) throw new Error('项目管理未打开')
  return hub
}
