import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { HubAction, HubOverview } from '@shared/project-hub'
import { useToastStore } from '../../components/common/Toast'
import { buildResearch, type Member } from './research-model'

function readArchive(key: string): Record<string, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    /* Storage may be disabled. */
  }
  return {}
}

function useHubState(active: boolean) {
  const [data, setData] = useState<HubOverview | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [show, setShow] = useState(false)
  const [path, setPath] = useState(['home'])
  const [scope, setScope] = useState('auto')
  const [file, setFile] = useState('')
  const [search, setSearch] = useState('')
  const [archived, setArchived] = useState(false)
  const request = useRef(0)
  const source = data?.repository ?? data?.directory
  const research = useMemo(() => (data ? buildResearch(data) : null), [data])
  const key = 'studio.project-board.archive.' + source
  const [revision, update] = useState(0)
  const archive = useMemo(() => readArchive(key), [key, revision])
  const hidden = (p: Member) => (typeof archive[p.id] === 'boolean' ? archive[p.id] : p.archived)
  function navigate(next: string[]) {
    setPath(next)
    setFile('')
    setShow(false)
  }
  const route = path.at(-1)!
  function go(dest: string) {
    const index = path.indexOf(dest)
    navigate(index >= 0 ? path.slice(0, index + 1) : [...path.slice(-19), dest])
  }
  function back() {
    navigate(path.length > 1 ? path.slice(0, -1) : ['home'])
  }
  function move(p: Member) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...archive, [p.id]: !hidden(p) }))
    } catch {
      useToastStore.getState().show('无法保存本机归档偏好', 'error')
      return
    }
    update((n) => n + 1)
    go('projects')
    useToastStore.getState().show(p.name + (hidden(p) ? ' 已恢复' : ' 已归档到本机列表'), 'info')
  }
  async function load(action: HubAction) {
    const id = ++request.current
    setBusy(true)
    setError('')
    try {
      const next = await window.cclinkStudio.workspaceState.hubOverview(action)
      if (id !== request.current || !next) return
      setData(next)
      if (action === 'read' && next.offline) {
        await load('refresh')
        return
      }
      if (action === 'choose' || typeof action === 'object') {
        navigate(['home'])
        setScope('auto')
        setSearch('')
        setArchived(false)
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
    file,
    setFile,
    search,
    setSearch,
    archived,
    setArchived,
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
