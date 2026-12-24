import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  localJournalDate,
  standaloneJournal,
  type JournalCommand,
  type JournalView,
  type JournalNode,
} from '@shared/hub-journal'
import type { Research } from './research-model'
import { saveJournalDocument, applyJournalEvidence } from './journal-document'

export type JournalPanel = 'doc' | 'today' | 'changes' | 'sources' | 'source'
function emptyNode(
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
  const [panel, setPanel] = useState<JournalPanel>('doc')
  const source = r?.data.repository ?? r?.data.directory ?? standaloneJournal
  const [record, setRecord] = useState<{ source: string; view: JournalView }>()
  const view = source && record?.source === source ? record.view : undefined
  const openPath = useRef<string | undefined>(undefined)
  openPath.current = view?.markdownPath
  // Whether the page follows the current date, or stays on a day the user picked.
  const following = useRef(true)
  const zone = useRef<string | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [collecting, setCollecting] = useState(false)
  const [month, setMonth] = useState('')
  const [selected, setSelected] = useState('')
  const [saving, setSaving] = useState(false)
  const seq = useRef(0)
  const selection = useRef('')
  const request = useCallback(
    async (action: JournalCommand['action']) => {
      const id = seq.current
      try {
        const result = await window.cclinkStudio.workspaceState.hubJournal({
          source,
          readAt: r?.data.readAt ?? 1,
          action,
        })
        if (seq.current !== id) return
        if (!result.ok) {
          setMessage(result.message)
          return
        }
        return result.view
      } catch {
        if (id === seq.current) setMessage('项目文档请求失败，请检查当前来源后重试')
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
      if (next) {
        const current = () => id === seq.current && selection.current === v.today
        const result = await applyJournalEvidence(v, next, current)
        if (id !== seq.current) return
        if (current() && result.message) setMessage(result.message)
        publish(result.view, v.today)
      }
      setCollecting(false)
    },
    [request, publish],
  )
  const seed = useMemo(() => (r ? initialJournal(r) : { seed: [], reports: [] }), [r])
  const select = useCallback(
    // Resolves to false only when unsaved text kept the page on its current day.
    async (
      date?: string,
      allowCollection = true,
      initialize?: 'convert' | 'blank',
    ): Promise<boolean> => {
      const today = localJournalDate(new Date(), zone.current)
      const target = date ?? today
      const id = seq.current
      if (selection.current && target !== selection.current) {
        if (!(await saveJournalDocument(openPath.current))) {
          setMessage('当前日期还有未保存的内容，已停止切换。请先在正文处理保存提示，再切换日期。')
          return false
        }
        if (id !== seq.current) return true
      }
      const previous = selection.current
      selection.current = target
      following.current = target === today
      setMessage('')
      const v = await request({
        kind: 'open',
        initialize,
        date,
        ...(target === today ? seed : {}),
      })
      if (selection.current !== target) return true
      if (!v) {
        // A failed read leaves the previous day on screen, so keep it selected as well.
        if (id === seq.current && previous) {
          selection.current = previous
          following.current = previous === today
        }
        return true
      }
      zone.current = v.timezone
      const opened = date ?? v.today
      selection.current = opened
      following.current = opened === v.today
      setSelected(opened)
      setMonth(opened.slice(0, 7))
      publish(v, opened)
      if (opened === v.today && allowCollection) void collect(v, false)
      return true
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
      following.current = true
      setRecord(undefined)
      setSelected('')
      setMonth('')
      setMessage('')
      setPanel('doc')
    }
    if (!active) {
      // A refresh made on another page must not suppress the first daily read here.
      localRefresh.current = false
      return
    }
    if (busy || !source) return
    // Returning to the document keeps the chosen day.
    const kept = () => (following.current ? undefined : selection.current || undefined)
    void select(kept(), !localRefresh.current)
    let opened = localJournalDate(new Date(), zone.current)
    let moving = false
    const timer = setInterval(() => {
      const now = localJournalDate(new Date(), zone.current)
      if (now === opened || moving) return
      moving = true
      void select(kept()).then((left) => {
        moving = false
        if (left) opened = now
      })
    }, 15000)
    return () => {
      seq.current++
      clearInterval(timer)
    }
  }, [active, busy, select, source, localRefresh])
  // The Markdown file owns the text. The page never writes the legacy nodes back.
  async function change(action: Extract<JournalCommand['action'], { kind: 'policy' | 'suggest' }>) {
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
  return {
    panel,
    setPanel,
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
