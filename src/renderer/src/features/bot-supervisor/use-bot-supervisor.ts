import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { WorkspaceRef } from '@shared/workspace-ref'
import type {
  BotProjectSnapshot,
  BotScope,
  BotTaskSnapshot,
  BotStatus,
} from '@shared/bot-supervisor/bot-supervisor-types'
import type { BotResult, BotCommand } from '@shared/ipc/bot-supervisor'

export const statuses: Record<BotStatus, string> = {
  draft: '草稿',
  running: '督导中',
  paused_by_user: '本人接管',
  blocked: '待处理',
  waiting_review: '待审阅',
  done: '已完成',
  dropped: '已放弃',
}
export function ledger(t?: BotTaskSnapshot) {
  return t?.readOnly ? t.preview : t?.document
}
export function goal(t: BotTaskSnapshot) {
  return (
    ledger(t)?.source.split('<!-- bot:steps -->')[0].split('## 目标与约束').at(-1)?.trim() || t.file
  )
}
export function badge(t: BotTaskSnapshot) {
  const d = ledger(t)
  if (t.readOnly) return d ? '待确认' : '只读'
  if (d?.status === 'blocked' && d.log.at(-1)?.includes('circuit_broken')) return '已熔断'
  return statuses[t.document.status]
}
export function useBotSupervisor(scope: BotScope, workspace: WorkspaceRef | null) {
  const rootPath = scope === 'project' && workspace?.kind === 'local' ? workspace.path : ''
  const [data, setData] = useState<BotProjectSnapshot>()
  type Selection = { file?: string; step?: string; newTask?: boolean }
  const [selected, setSelected] = useState<Record<string, Selection>>({})
  const selection = selected[rootPath] ?? {}
  const select = (value: Selection) =>
    setSelected((previous) => ({ ...previous, [rootPath]: value }))
  // In-memory only. Settings activates its own fixed workspace and unmounts the editor.
  const [drafts] = useState(() => new Map<string, unknown>())
  const [notice, tell] = useState('')
  const [busy, setBusy] = useState(false)
  const epoch = useRef(0),
    sequence = useRef(0)
  const [root, setRoot] = useState('')
  const snapshot = root === rootPath ? data : undefined
  const api = window.cclinkStudio.botSupervisor
  const refresh = useCallback(async () => {
    if (!rootPath) return
    const n = ++sequence.current
    try {
      const result = await api.snapshot({ rootPath })
      if (n !== sequence.current) return
      if (!result.success) throw Error(result.error)
      setData(result.data)
    } catch (e) {
      if (n === sequence.current) {
        setData(undefined)
        tell(String(e))
      }
    }
  }, [api, rootPath])
  useEffect(() => {
    setRoot(rootPath)
    setData(undefined)
    tell('')
    setBusy(false)
    if (!rootPath) return
    void refresh()
    return () => {
      epoch.current++
      sequence.current++
    }
  }, [rootPath, refresh])
  const projectId = snapshot?.projectId
  useEffect(() => {
    if (!rootPath || !snapshot?.enabled) return
    const focus = () => void refresh()
    window.addEventListener('focus', focus)
    const off = api.onChanged((e) => {
      if (e.scope === scope && (!projectId || e.projectId === projectId)) void refresh()
    })
    return () => {
      off()
      window.removeEventListener('focus', focus)
    }
  }, [api, rootPath, projectId, refresh, scope, snapshot?.enabled])
  const tasks = snapshot?.tasks ?? []
  const task = selection.newTask
    ? undefined
    : (tasks.find((t) => t.file === selection.file) ?? tasks[0])
  const doc = ledger(task)
  const current = doc?.steps.find((s) => !s.done)
  const step = doc?.steps.find((s) => s.id === selection.step) ?? current ?? doc?.steps.at(-1)
  const session = snapshot?.sessions.find(
    (s) => s.taskId === doc?.id && s.stepId === step?.id && s.id === step?.target,
  )
  const project = { rootPath, projectId: projectId ?? '' }
  const request = { ...project, taskId: doc?.id ?? '', expectedHash: task?.hash ?? '' }
  async function run<T>(
    action: () => Promise<BotResult<T>>,
    message = '',
    after?: (value: T) => void,
  ) {
    const version = epoch.current
    setBusy(true)
    tell('')
    try {
      const result = await action()
      if (version !== epoch.current) return false
      if (!result.success) throw Error(result.error)
      tell(message)
      after?.(result.data)
      return true
    } catch (e) {
      if (version === epoch.current) tell(String(e))
      return false
    } finally {
      if (version === epoch.current) {
        await refresh()
        if (version === epoch.current) setBusy(false)
      }
    }
  }
  const command = (action: BotCommand['action'], instruction?: string) =>
    run(
      () => api.command({ ...request, action, instruction }),
      '',
      () => select({ file: task?.file }),
    )
  const stage = doc && snapshot?.stages[doc.id]
  return {
    api,
    drafts,
    scope,
    workspace,
    project,
    request,
    snapshot,
    task,
    doc,
    current,
    step,
    session,
    stage,
    run,
    command,
    busy,
    notice,
    select,
    tell,
    refresh,
  }
}
export const BotContext = createContext<ReturnType<typeof useBotSupervisor> | null>(null)
export function useSupervisor() {
  const state = useContext(BotContext)
  if (!state) throw Error('缺少项目 Bot 上下文')
  return state
}
export function useBotDraft<T>(field: string, initial: T) {
  const { drafts, project, task } = useSupervisor()
  const key = JSON.stringify([project.rootPath, project.projectId, task?.file, field])
  const [value, set] = useState<T>(() => (drafts.has(key) ? (drafts.get(key) as T) : initial))
  return [
    value,
    (next: T) => {
      if (next === initial) drafts.delete(key)
      else drafts.set(key, next)
      set(next)
    },
  ] as const
}
