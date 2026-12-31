import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  localJournalDate,
  standaloneJournal,
  type JournalCommand,
  type JournalView,
  type JournalNode,
} from '@shared/hub-journal'
import { useProjectRollup } from './use-project-rollup'
import { useToastStore } from '../../components/common/Toast'
import { useEditorStore } from '../../stores/editor-store'
import type { Research } from './research-model'
import { saveJournalDocument, journalSavedText } from './journal-document'

export type JournalPanel = 'doc' | 'rules' | 'today' | 'changes' | 'sources' | 'source'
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
export function usePanorama(r: Research | null, active: boolean, busy: boolean) {
  const [panel, setPanel] = useState<JournalPanel>('doc')
  const source = r?.data.repository ?? r?.data.directory ?? standaloneJournal
  const [record, setRecord] = useState<{ source: string; view: JournalView }>()
  const view = source && record?.source === source ? record.view : undefined
  const openPath = useRef<string | undefined>(undefined)
  openPath.current = view?.day?.date === view?.today ? view?.markdownPath : undefined
  const rulesPathRef = useRef<string | undefined>(undefined)
  rulesPathRef.current = view?.rulesPath
  // Whether the page follows the current date, or stays on a day the user picked.
  const following = useRef(true)
  const zone = useRef<string | undefined>(undefined)
  const [message, setMessage] = useState('')
  const [month, setMonth] = useState('')
  const [selected, setSelected] = useState('')
  const displayed = useRef('')
  const [saving, setSaving] = useState(false)
  const seq = useRef(0)
  const navigation = useRef(0)
  const panelMove = useRef(0)
  const selection = useRef('')
  const request = useCallback(
    async (action: JournalCommand['action'], move?: number) => {
      const id = seq.current
      const current = () =>
        seq.current === id && (move === undefined || move === navigation.current)
      try {
        const result = await window.cclinkStudio.workspaceState.hubJournal({
          source,
          readAt: r?.data.readAt ?? 1,
          action,
        })
        if (!current()) return
        if (!result.ok) {
          setMessage(result.message)
          return
        }
        return result.view
      } catch {
        if (current()) setMessage('项目文档请求失败，请检查当前来源后重试')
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
  const seed = useMemo(() => (r ? initialJournal(r) : { seed: [], reports: [] }), [r])
  const openDate = useCallback(
    // Undefined keeps the workday rollover pending, including when opening the next day failed.
    async (date?: string, nextPanel?: JournalPanel): Promise<JournalView | undefined> => {
      const today = localJournalDate(new Date(), zone.current)
      const target = date ?? today
      const id = seq.current
      const move = ++navigation.current
      const current = () => move === navigation.current && id === seq.current
      const previous = displayed.current
      if (rulesPathRef.current) {
        const rulesSaved = await saveJournalDocument(rulesPathRef.current)
        if (!current()) return undefined
        if (!rulesSaved) {
          setMessage('生成规则还有未保存的修改，请先处理保存提示后再切换。')
          return undefined
        }
      }
      if (previous && (target !== previous || nextPanel === 'doc')) {
        const saved = await saveJournalDocument(openPath.current)
        if (!current()) return undefined
        if (!saved) {
          setMessage('当前日期还有未保存的内容，已停止切换。请先在正文处理保存提示，再切换日期。')
          return undefined
        }
      }
      selection.current = target
      following.current = target === today
      setMessage('')
      const v = await request(
        {
          kind: 'open',
          date,
          ...(target === today ? seed : {}),
        },
        move,
      )
      if (!current()) return undefined
      if (!v) {
        selection.current = previous
        following.current = !date || previous === today
        if (!date && previous && previous !== today) {
          // The previous editor was saved above. Never leave yesterday editable after midnight.
          setRecord((prev) => {
            if (!prev || prev.source !== source || prev.view.today !== previous) return prev
            const markdown = journalSavedText(prev.view)
            return { ...prev, view: { ...prev.view, today, markdown } }
          })
        }
        return undefined
      }
      zone.current = v.timezone
      const opened = date ?? v.today
      displayed.current = opened
      selection.current = opened
      following.current = opened === v.today
      setSelected(opened)
      setMonth(opened.slice(0, 7))
      if (nextPanel) {
        panelMove.current++
        setPanel(nextPanel)
      }
      publish(v, opened)
      return v
    },
    [seed, request, publish, source],
  )
  const select = useCallback(
    async (date?: string, nextPanel?: JournalPanel): Promise<boolean> =>
      Boolean(await openDate(date, nextPanel)),
    [openDate],
  )
  const previousSource = useRef(source)
  useEffect(() => {
    seq.current++
    setSaving(false)
    if (previousSource.current !== source) {
      previousSource.current = source
      displayed.current = ''
      selection.current = ''
      following.current = true
      setRecord(undefined)
      setSelected('')
      setMonth('')
      setMessage('')
      setPanel('doc')
    }
    if (!active) {
      return
    }
    if (busy || !source) return
    // Returning to the document keeps the chosen day.
    const kept = () => (following.current ? undefined : selection.current || undefined)
    void select(kept())
    let opened = localJournalDate(new Date(), zone.current)
    let moving = false
    const timer = setInterval(() => {
      const now = localJournalDate(new Date(), zone.current)
      if (
        moving ||
        (now === opened && (!following.current || !displayed.current || displayed.current === now))
      )
        return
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
  }, [active, busy, select, source])
  // The Markdown file owns the text. The page never writes the legacy nodes back.
  async function change(action: Extract<JournalCommand['action'], { kind: 'suggest' }>) {
    const id = seq.current
    setSaving(true)
    setMessage('')
    const next = await request(action)
    if (id !== seq.current) return
    setSaving(false)
    if (!next) return
    if (!next.suggestion) publish(next, action.date)
    return next
  }
  const resetRules = useCallback(async () => {
    if (!view) return
    const id = seq.current
    setSaving(true)
    setMessage('')
    if (view.rulesPath) {
      const saved = await saveJournalDocument(view.rulesPath)
      if (id !== seq.current) return
      if (!saved) {
        setSaving(false)
        setMessage('生成规则存在未处理的保存错误或外部冲突，请先处理后再恢复默认。')
        return
      }
    }
    const next = await request({ kind: 'reset-rules', date: selected || view.today })
    if (id !== seq.current) return
    setSaving(false)
    if (!next) return
    let reloaded = true
    if (next.rulesPath && useEditorStore.getState().files[next.rulesPath]) {
      const status = await useEditorStore
        .getState()
        .checkExternalChange(next.rulesPath)
        .catch(() => 'conflict' as const)
      if (id !== seq.current) return
      reloaded = status !== 'conflict'
    }
    publish(next, selected || view.today)
    if (!reloaded) {
      setMessage('已恢复磁盘默认规则，但编辑器检测到新输入，请确认是否重新载入磁盘版本。')
      return
    }
    useToastStore.getState().show('已恢复默认生成规则', 'success')
  }, [view, request, selected, publish])

  const openPanel = useCallback(
    async (nextPanel: JournalPanel): Promise<boolean> => {
      const id = seq.current
      const step = ++panelMove.current
      if (panel === 'rules' && nextPanel !== 'rules' && view?.rulesPath) {
        const saved = await saveJournalDocument(view.rulesPath)
        if (id !== seq.current || step !== panelMove.current) return false
        if (!saved) {
          setMessage('生成规则还有未保存的修改，请先处理保存提示后再切换。')
          return false
        }
      }
      setPanel(nextPanel)
      return true
    },
    [panel, view?.rulesPath],
  )

  const openSourcesFromRules = useCallback(async () => {
    if (!view) return
    const id = seq.current
    const move = navigation.current
    if (view.rulesPath) {
      const saved = await saveJournalDocument(view.rulesPath)
      if (id !== seq.current || move !== navigation.current) return
      if (!saved) {
        setMessage('生成规则还有未保存的修改或存在外部冲突，请先处理后再切换。')
        return
      }
    }
    if (selected === view.today && view.day?.date === view.today) {
      panelMove.current++
      setPanel('sources')
      return
    }
    await openDate(view.today, 'sources')
  }, [view, selected, openDate])

  const names = useMemo(() => new Map(r?.projects.map((p) => [p.id, p.name])), [r])
  const rollup = useProjectRollup(
    source,
    active && selected === view?.today ? view : undefined,
    r?.data,
    names,
  )
  return {
    rollup,
    panel,
    setPanel: openPanel,
    view,
    selected,
    select,
    month,
    setMonth,
    message,
    retry: () => select(following.current ? undefined : selected || undefined),
    setMessage,
    change,
    resetRules,
    saving,
    openSourcesFromRules,
  }
}
