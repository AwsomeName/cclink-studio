import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  localJournalDate,
  type JournalCommand,
  type JournalView,
  type JournalNode,
} from '@shared/hub-journal'
import type { Research } from './research-model'

export type Dashboard = 'panorama' | 'today' | 'engineering'
export function emptyNode(
  title: string,
  parent: string | null,
  rank: number,
  id: string = crypto.randomUUID(),
): JournalNode {
  return {
    id,
    parent,
    title: title.slice(0, 240),
    progress: '',
    plan: '',
    links: [],
    rank,
    pinned: false,
    status: '推进中',
  }
}
export function initialJournal(r: Research) {
  const seed: JournalNode[] = []
  const used = new Set<string>()
  function member(parent: string, p: Research['projects'][number]) {
    if (p.archived) return
    const n = emptyNode(p.name, parent, seed.length, parent + ':' + p.id)
    n.links = [p.id]
    n.plan = p.next ?? ''
    if (p.tasks.some((t) => t.status === 'blocked')) n.status = '阻塞'
    seed.push(n)
    used.add(p.id)
  }
  for (const g of r.groups) {
    const section = emptyNode(g.name, null, seed.length, 'product:' + g.id)
    section.progress = g.summary
    seed.push(section)
    for (const p of g.members) member(section.id, p)
  }
  for (const service of [true, false]) {
    const members = r.projects.filter(
      (p) => !p.archived && !used.has(p.id) && r.services.includes(p) === service,
    )
    if (!members.length) continue
    const group = emptyNode(
      service ? '公共服务' : '其他项目',
      null,
      seed.length,
      service ? 'services' : 'independent',
    )
    seed.push(group)
    for (const p of members) member(group.id, p)
  }
  const reports = r.projects.map((p) => ({
    id: p.id,
    name: p.name.slice(0, 240),
    repo: p.repo,
    summary: (p.recent[0]?.title || p.summary || p.reports[0]?.title || p.description).slice(
      0,
      32000,
    ),
    path: p.recent[0]?.source ?? p.reports[0]?.path ?? 'projects/registry.json',
  }))
  return { seed, reports }
}
export function usePanorama(
  r: Research | null,
  active: boolean,
  busy: boolean,
  localRefresh: React.RefObject<boolean>,
) {
  const [dashboard, setDashboard] = useState<Dashboard>(() =>
    localStorage.getItem('studio.hub.dashboard') === 'engineering' ? 'engineering' : 'panorama',
  )
  const source = r?.data.repository ?? r?.data.directory
  const [record, setRecord] = useState<{ source: string; view: JournalView }>()
  const view = source && record?.source === source ? record.view : undefined
  const [message, setMessage] = useState('')
  const [collecting, setCollecting] = useState(false)
  const [month, setMonth] = useState('')
  const [selected, setSelected] = useState('')
  const [saving, setSaving] = useState(false)
  const seq = useRef(0)
  const selection = useRef('')
  const request = useCallback(
    async (action: JournalCommand['action']) => {
      if (!r || !source) return
      const id = seq.current
      try {
        const result = await window.cclinkStudio.workspaceState.hubJournal({
          source,
          readAt: r.data.readAt,
          action,
        })
        if (seq.current !== id) return
        if (!result.ok) {
          setMessage(result.message)
          return
        }
        return result.view
      } catch {
        if (id === seq.current) setMessage('全景请求失败，请检查当前来源后重试')
      }
    },
    [r, source],
  )
  const publish = useCallback(
    (next: JournalView, date: string) => {
      if (!source || date !== selection.current) return
      setRecord((prev) =>
        prev?.source === source &&
        prev.view.day?.date === date &&
        next.day &&
        prev.view.day.revision > next.day.revision
          ? prev
          : { source, view: next },
      )
    },
    [source],
  )
  const collect = useCallback(
    async (v: JournalView, manual: boolean) => {
      if (!v.day || !v.policy.repos.length || (!manual && v.day.collected)) return
      const id = seq.current
      setCollecting(true)
      setMessage('')
      const next = await request({
        kind: 'collect',
        date: v.today,
        revision: v.day.revision,
        manual,
      })
      if (id !== seq.current) return
      if (next) publish(next, v.today)
      setCollecting(false)
    },
    [request, publish],
  )
  const seed = useMemo(() => (r ? initialJournal(r) : undefined), [r])
  const select = useCallback(
    async (date?: string, allowCollection = true) => {
      const target = date ?? localJournalDate()
      selection.current = target
      setMessage('')
      const v = await request({
        kind: 'open',
        date,
        ...(target === localJournalDate() ? seed : {}),
      })
      if (!v || selection.current !== target) return
      setSelected(target)
      setMonth(target.slice(0, 7))
      publish(v, target)
      if (target === v.today && allowCollection) void collect(v, false)
    },
    [seed, request, publish, collect],
  )
  const previousSource = useRef(source)
  useEffect(() => {
    seq.current++
    setCollecting(false)
    setSaving(false)
    if (previousSource.current !== source) {
      previousSource.current = source
      selection.current = ''
      setRecord(undefined)
      setSelected('')
      setMonth('')
      setMessage('')
    }
    if (!active || busy || !source) return
    const last = selection.current
    const refresh = localRefresh.current
    void select(refresh && last ? last : undefined, !refresh)
    let opened = localJournalDate()
    const timer = setInterval(() => {
      const now = localJournalDate()
      if (now === opened) return
      opened = now
      void select()
    }, 15000)
    return () => {
      seq.current++
      clearInterval(timer)
    }
  }, [active, busy, select, source, localRefresh])
  async function change(action: Exclude<JournalCommand['action'], { kind: 'open' | 'collect' }>) {
    setSaving(true)
    setMessage('')
    const next = await request(action)
    setSaving(false)
    if (!next) return
    if (!next.suggestion) publish(next, action.date)
    if (
      action.kind === 'policy' &&
      next.policy.repos.length &&
      JSON.stringify(action.policy) === JSON.stringify(next.policy)
    )
      void collect(next, true)
    return next
  }
  function switchDashboard(dest: Dashboard) {
    setDashboard(dest)
    localStorage.setItem('studio.hub.dashboard', dest === 'engineering' ? dest : 'panorama')
    if (dest === 'today') void select()
  }
  return {
    dashboard,
    switchDashboard,
    view,
    selected,
    select,
    month,
    setMonth,
    message,
    setMessage,
    change,
    saving,
    collecting,
    collect,
  }
}
