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
import type { HubAction, HubOverview } from '@shared/project-hub'
import { useUIStore } from '../../stores/ui-store'
import { fileOwner, type SidebarMode, type FileTarget, type FileScope } from './hub-files'
import { useAppPageStore } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { buildResearch, changePath, type Member } from './research-model'

function readHidden(key: string): Record<string, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    /* Storage may be disabled. */
  }
  return {}
}

export const projectTabs = [
  '项目概览',
  '研发进度',
  '功能清单',
  '研发动态',
  '技术架构',
  '质量与风险',
  '未来规划',
  '知识与决策',
] as const
export type ProjectTab = (typeof projectTabs)[number]
export type ProjectFocus = ProjectTab | 'done' | 'todo' | 'risk' | 'daily' | 'releases'
function useHubState(active: boolean) {
  const [data, setData] = useState<HubOverview | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [show, setShow] = useState(false)
  const [path, setPath] = useState(['home'])
  const [scope, setScope] = useState('auto')
  const [mode, setMode] = useState<SidebarMode>('projects')
  const [fileScope, setFileScope] = useState<FileScope>('all')
  const [target, setTarget] = useState<FileTarget>()
  const [reveal, setReveal] = useState<{ path: string }>()
  const [references, setReferences] = useState<Record<string, string[]>>({})
  const [preview, setPreview] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'todo' | 'risk' | 'archived' | 'hidden'>('all')
  const [page, setPage] = useState(0)
  const [focus, setFocus] = useState<ProjectFocus>('项目概览')
  const request = useRef(0)
  const source = data?.repository ?? data?.directory
  useLayoutEffect(() => {
    if (!active || !source) return
    useAppPageStore.setState({ hubSource: source })
    return () => useAppPageStore.setState({ hubSource: undefined })
  }, [active, source])
  const research = useMemo(() => (data ? buildResearch(data) : null), [data])
  const key = 'studio.project-board.hidden.' + source
  const [revision, update] = useState(0)
  const personal = useMemo(() => readHidden(key), [key, revision])
  const hidden = (p: Member) => p.archived || personal[p.id] === true
  function navigate(next: string[]) {
    setPath(next)
    setTarget(undefined)
    setShow(false)
  }
  const route = path.at(-1)!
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
    setFilter('all')
    setPage(0)
    go('projects')
    useToastStore.getState().show(p.name + (hidden(p) ? ' 已恢复' : ' 已在本机隐藏'), 'info')
  }
  async function load(action: HubAction) {
    const id = ++request.current
    setBusy(true)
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
      if (switched) setPreview(false)
      setData(next)
      if (action === 'read' && next.offline) {
        await load('refresh')
        return
      }
      if (action === 'choose' || typeof action === 'object') {
        navigate(['home'])
        setMode('projects')
        setFileScope('all')
        setReveal(undefined)
        setScope('auto')
        setSearch('')
        setFilter('all')
        setPage(0)
      }
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (id === request.current) setBusy(false)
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
    source,
    research,
    busy,
    error,
    setError,
    load,
    go,
    back,
    path,
    route,
    show,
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
    search,
    setSearch,
    filter,
    setFilter,
    page,
    setPage,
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
export function useHub() {
  const hub = useContext(Context)
  if (!hub) throw new Error('项目管理未打开')
  return hub
}
