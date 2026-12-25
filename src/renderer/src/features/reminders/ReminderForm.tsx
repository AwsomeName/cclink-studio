import { useEffect, useMemo, useRef, useState } from 'react'
import {
  nextReminder,
  renderReminder,
  type ReminderRow,
  type ReminderView,
} from '@shared/scheduled-task/reminder'
import { manage, request, useReminderFocus } from './reminder-navigation'
import './reminders.css'

export function localDay(d = new Date()) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
export const label = (scope: string | null) =>
  scope ? '项目 · ' + scope.split('/').at(-1) : 'Studio 个人'
export const when = (n: number) =>
  new Date(n).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export function candidates(text: string) {
  const rows: ReminderRow[] = []
  for (const line of text.split('\n')) {
    const cells = line
      .replace(/[*_\x60]/g, '')
      .trim()
      .replace(/^\|/, '')
      .split('|')
      .map((s) => s.trim())
    const time = /^([01]?\d|2[0-3])[:：]([0-5]\d)(?:\s*[-–—~至～].*)?$/.exec(cells[0])
    if (time && cells[1])
      rows.push({
        id: String(rows.length + 1),
        rule: time[1].padStart(2, '0') + ':' + time[2],
        text: cells[1].slice(0, 240),
      })
    if (rows.length >= 100) break
  }
  return rows
}
export function ReminderFromReply({
  text,
  workspace,
  conversation,
}: {
  text: string
  workspace?: string | null
  conversation?: string
}) {
  const rows = useMemo(() => candidates(text), [text])
  const [open, setOpen] = useState(false)
  const [plans, setPlans] = useState<ReminderView[]>([])
  const version = useReminderFocus((s) => s.version)
  useEffect(() => {
    if (!open || !conversation) return
    let alive = true
    void request({ action: 'list' })
      .then((data) => {
        if (alive) setPlans(data.items.filter((i) => i.conversation === conversation))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [conversation, open, version])
  if (!rows.length) return null
  const project = workspace?.startsWith('/') ? workspace : undefined
  return (
    <div className="reminders rem-reply-wrap">
      <div className="rem-reply-bar">
        <button type="button" className="rem-btn rem-btn-sm" onClick={() => setOpen(!open)}>
          {open ? '收起提醒' : '设为提醒'}
        </button>
        {open &&
          plans.map((p) => (
            <button
              key={p.file}
              type="button"
              className="rem-btn rem-btn-ghost rem-btn-sm"
              onClick={() =>
                manage({
                  kind: 'plan',
                  scope: p.scope,
                  file: p.file,
                  row: p.upcoming[0]?.row ?? '1',
                })
              }
            >
              管理提醒 · {p.doc?.title ?? p.file} ·{' '}
              {p.enabled
                ? p.upcoming[0]
                  ? when(p.upcoming[0].at)
                  : '等待条件或已结束'
                : '已暂停'}
            </button>
          ))}
      </div>
      {open && (
        <ReminderForm
          rows={rows}
          project={project}
          projects={project ? [project] : []}
          conversation={conversation}
          onClose={() => setOpen(false)}
          onSave={(item) => {
            setOpen(false)
            manage({
              kind: 'plan',
              scope: item.scope,
              file: item.file,
              row: item.upcoming[0]?.row ?? '1',
            })
          }}
        />
      )}
    </div>
  )
}
type Props = {
  project?: string
  defaultScope?: string
  projects: string[]
  rows?: ReminderRow[]
  conversation?: string
  onClose: () => void
  onSave: (item: ReminderView) => void
}
export function ReminderForm({
  project,
  defaultScope,
  projects,
  rows,
  conversation,
  onClose,
  onSave,
}: Props) {
  const [scope, setScope] = useState(project ?? defaultScope ?? '')
  const [period, setPeriod] = useState('指定日期')
  const [day, setDay] = useState(localDay())
  const [time, setTime] = useState('09:00')
  const [title, setTitle] = useState(rows ? '日常作息' : '')
  const [body, setBody] = useState('')
  const [lead, setLead] = useState(0)
  const [omit, setOmit] = useState<string[]>([])
  const [tasks, setTasks] = useState<{ title: string; id: string }[]>([])
  const [task, setTask] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const id = useRef(crypto.randomUUID())
  const condition = period.startsWith('运行')
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  useEffect(() => {
    setTasks([])
    setTask('')
    setError('')
    if (!condition || !scope) return
    let live = true
    void window.cclinkStudio.scheduledTasks
      .list(scope)
      .then((r) => {
        if (live) {
          setTasks(r.tasks.map((t) => t.definition))
          if (!r.success) setError(r.error?.message ?? '读取任务失败')
        }
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
    return () => {
      live = false
    }
  }, [condition, scope])
  const chosen = tasks.find((t) => t.id === task)
  const prepared = (rows ?? [{ id: '1', rule: time, text: body.trim() }]).map((r) => {
    if (condition) return { ...r, rule: (chosen?.title ?? '选择任务') + ' · ' + period, at: null }
    const [h, m] = r.rule.split(':').map(Number)
    const minutes = h * 60 + m - lead
    if (!day || !time || minutes < 0) return { ...r, at: null }
    const end = new Date(day + 'T12:00')
    end.setDate(end.getDate() + 2)
    const range =
      period === '指定日期' ? day : period === '连续三天' ? day + ' 至 ' + localDay(end) : period
    const rule =
      range +
      ' ' +
      String(Math.floor(minutes / 60)).padStart(2, '0') +
      ':' +
      String(minutes % 60).padStart(2, '0')
    return { ...r, rule, at: nextReminder(rule, timezone, Date.now()) }
  })
  const selected = prepared.filter(
    (r) => !omit.includes(r.id) && (condition ? !!chosen : r.at !== null) && r.text,
  )
  async function save() {
    if (pending || !selected.length) return
    setPending(true)
    setError('')
    try {
      if (!condition && selected.some((r) => r.at !== null && r.at <= Date.now()))
        throw Error('已过触发时间，请重新核对')
      const raw = renderReminder({
        cclink: 'reminder/1',
        id: id.current,
        title: title.trim() || selected[0].text.slice(0, 48),
        timezone,
        ...(chosen && condition ? { taskId: chosen.id } : {}),
        rows: selected.map(({ id, rule, text }) => ({ id, rule, text })),
      })
      const data = await request({ action: 'create', scope: scope || null, raw, conversation })
      const item = data.items.find((i) => i.file === data.saved)
      if (!item) throw Error('请重新读取提醒计划核对保存结果')
      onSave(item)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="rem-form-card">
      <div className="rem-form-head">
        <strong>{rows ? '从时间表创建' : '新建提醒'}</strong>
        <small>{timezone}</small>
      </div>
      <div className="rem-form-grid">
        <label className="rem-field">
          <span className="rem-field-label">保存到</span>
          {project && !rows ? (
            <span className="rem-field-static" title={project}>
              {label(project)}
            </span>
          ) : (
            <select
              value={scope}
              onChange={(e) => {
                setScope(e.target.value)
                if (!e.target.value && condition) setPeriod('指定日期')
              }}
            >
              <option value="">Studio 个人</option>
              {scope && !projects.includes(scope) && (
                <option value={scope} title={scope}>
                  {label(scope)}
                </option>
              )}
              {projects.map((p) => (
                <option key={p} value={p} title={p}>
                  {label(p)}
                </option>
              ))}
            </select>
          )}
        </label>
        <label className="rem-field">
          <span className="rem-field-label">规则</span>
          <select value={period} onChange={(e) => setPeriod(e.target.value)}>
            {[
              '指定日期',
              '连续三天',
              '每天',
              '工作日',
              ...(scope && !rows ? ['运行成功', '运行失败'] : []),
            ].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        {condition ? (
          <label className="rem-field">
            <span className="rem-field-label">定时任务</span>
            <select aria-label="定时任务" value={task} onChange={(e) => setTask(e.target.value)}>
              <option value="">{tasks.length ? '选择定时任务' : '本项目暂无定时任务'}</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} · {t.id.slice(0, 6)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            {['指定日期', '连续三天'].includes(period) && (
              <label className="rem-field">
                <span className="rem-field-label">开始日期</span>
                <input
                  aria-label="开始日期"
                  type="date"
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </label>
            )}
            {!rows && (
              <label className="rem-field">
                <span className="rem-field-label">时间</span>
                <input
                  aria-label="时间"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
              </label>
            )}
            <label className="rem-field">
              <span className="rem-field-label">提前提醒</span>
              <select
                aria-label="提前提醒"
                value={lead}
                onChange={(e) => setLead(Number(e.target.value))}
              >
                <option value="0">准点</option>
                <option value="5">提前 5 分钟</option>
                <option value="10">提前 10 分钟</option>
              </select>
            </label>
          </>
        )}
        <label className="rem-field">
          <span className="rem-field-label">计划名称（选填）</span>
          <input
            placeholder="计划名称（选填）"
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {!rows && (
          <label className="rem-field span-2">
            <span className="rem-field-label">通知内容</span>
            <input
              placeholder="通知内容"
              maxLength={240}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
        )}
      </div>
      {prepared.length > 0 && (
        <div className="rem-form-preview-list">
          {prepared.map((r) => (
            <label key={r.id} className="rem-form-preview-item">
              <span className="rem-form-preview-main">
                {rows && (
                  <input
                    type="checkbox"
                    disabled={r.at === null}
                    checked={r.at !== null && !omit.includes(r.id)}
                    onChange={(e) =>
                      setOmit(e.target.checked ? omit.filter((k) => k !== r.id) : [...omit, r.id])
                    }
                  />
                )}
                <span>
                  {r.rule} {r.text}
                </span>
              </span>
              <small>
                {condition
                  ? '每次命中提醒一次'
                  : r.at === null
                    ? '已过期或跨日，跳过'
                    : '下次 ' + when(r.at)}
              </small>
            </label>
          ))}
        </div>
      )}
      {error && (
        <p className="rem-alert-banner" role="alert">
          {error}
        </p>
      )}
      <div className="rem-form-actions">
        <button
          type="button"
          className="rem-btn rem-btn-primary"
          disabled={pending || !selected.length}
          onClick={() => void save()}
        >
          确认创建 {selected.length} 项
        </button>
        <button type="button" className="rem-btn" onClick={onClose}>
          取消
        </button>
      </div>
    </div>
  )
}
