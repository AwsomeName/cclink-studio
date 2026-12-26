import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  describeLongtermSchedule,
  type LongtermProperties,
  type LongtermSchedule,
} from '@shared/work-task/longterm-task-file'
import type { LongtermListItemDto, LongtermSnapshotDto } from '@shared/ipc/work-task'
import type { ScheduledTaskSnapshot } from '@shared/scheduled-task/scheduled-task-types'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore, useWorkspaceStore } from '../../stores'
import { useToastStore } from '../../components/common/Toast'
import { MarkdownEditor } from '../../components/workbench/MarkdownEditor'
import { IconPlus, IconRefresh } from '../../components/common/Icons'
import type { Tab } from '../../types'
import { openWorkTaskTab, openNewLongtermForm } from './work-task-actions'
import './work-task.css'

/**
 * 长期任务 (L1, ADR 0035). The `.longterm.md` file holds the duty, schedule and 运行记录; the
 * scheduled-task service owns when it runs, whether it is enabled on this device, and each run.
 * This UI only reads both and calls their existing commands.
 */

const RUN_STATUS: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '中断',
  missed: '错过',
  skipped: '跳过',
}

function formatTime(value: number | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function localRoot(ref: WorkspaceRef): string | null {
  return ref.kind === 'local' ? ref.path : null
}

/** This device's view of a long-term task's schedule (enabled, next run, latest run). */
function useScheduled(root: string | null): {
  byId: Map<string, ScheduledTaskSnapshot>
  refresh: () => Promise<void>
} {
  const [byId, setById] = useState(new Map<string, ScheduledTaskSnapshot>())
  const refresh = useCallback(async () => {
    if (!root) return
    const result = await window.cclinkStudio.scheduledTasks.list(root).catch(() => null)
    if (result?.success) setById(new Map(result.tasks.map((task) => [task.definition.id, task])))
  }, [root])
  useEffect(() => {
    void refresh()
    if (!root) return
    return window.cclinkStudio.scheduledTasks.onChanged((path) => {
      if (path === root) void refresh()
    })
  }, [root, refresh])
  return { byId, refresh }
}

function enabledLabel(task: ScheduledTaskSnapshot | undefined): string {
  if (!task) return '未登记'
  if (task.activation.enabled) return '本机已启用'
  if (task.activation.suspensionReason === 'definition-changed') return '定义已变，需重新启用'
  return '本机未启用'
}

export function LongtermSidebar({
  workspaceRef,
}: {
  workspaceRef: WorkspaceRef
}): React.ReactElement {
  const root = localRoot(workspaceRef)
  const [items, setItems] = useState<LongtermListItemDto[] | null>(null)
  const [warning, setWarning] = useState<string>()
  const [error, setError] = useState<string | null>(null)
  const scheduled = useScheduled(root)
  const activePath = useTabStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.filePath,
  )

  const request = useRef(0)
  const refresh = useCallback(async () => {
    const ticket = ++request.current
    if (!root) return
    const result = await window.cclinkStudio.workTask.listLongterm()
    if (ticket !== request.current) return
    if (result.success) {
      setItems(result.data)
      setWarning(result.warning)
      setError(null)
    } else setError(result.error)
  }, [root])

  useEffect(() => {
    setItems(null)
    setWarning(undefined)
    setError(null)
    void refresh()
    const unsubscribe = window.cclinkStudio.workTask.onChanged((changed) => {
      if (changed === root) void refresh()
    })
    return unsubscribe
  }, [refresh, root])

  return (
    <div className="work-task-sidebar" aria-label="周期值守">
      <div className="sidebar-header">
        <span className="sidebar-header-title">周期值守</span>
        <span className="work-task-section-hint">周期</span>
        <button
          type="button"
          className="sidebar-header-action"
          onClick={() => openNewLongtermForm()}
          disabled={!root}
          title="新建周期值守"
          aria-label="新建周期值守"
        >
          <IconPlus size={14} />
        </button>
        <button
          type="button"
          className="sidebar-header-action"
          onClick={() => void Promise.all([refresh(), scheduled.refresh()])}
          disabled={!root}
          title="刷新"
          aria-label="刷新周期值守"
        >
          <IconRefresh size={14} />
        </button>
      </div>
      {root && !error && warning && (
        <p role="alert" className="work-task-error">
          {warning}
        </p>
      )}
      <div className="work-task-tree" role="tree" aria-label="周期值守列表">
        {!root ? (
          <p className="work-task-empty">周期值守属于本地项目，请先打开一个本地项目。</p>
        ) : error ? (
          <p className="work-task-empty work-task-error">{error}</p>
        ) : items === null ? (
          <p className="work-task-empty">正在读取…</p>
        ) : items.length === 0 ? (
          warning ? null : (
            <div className="work-task-empty">
              <p>这个项目还没有周期值守。</p>
              <button
                type="button"
                className="sidebar-primary-button"
                onClick={() => openNewLongtermForm()}
              >
                新建周期值守
              </button>
              <p className="muted">也可以在文件树里右键一个文件夹，选「为它建周期值守」。</p>
            </div>
          )
        ) : (
          items.map((item) => {
            const task = item.scheduledTask ? scheduled.byId.get(item.scheduledTask) : undefined
            return (
              <button
                type="button"
                role="treeitem"
                key={item.path}
                className={`work-task-tree-row work-task-tree-task longterm-tree-task${activePath === item.path ? ' active' : ''}`}
                style={{ paddingLeft: 12 }}
                title={
                  item.error ? `${item.relativePath}\n格式有误：${item.error}` : item.relativePath
                }
                onClick={() => openWorkTaskTab(item.path, item.title)}
              >
                <span className={`longterm-dot ${task?.activation.enabled ? 'on' : ''}`} />
                <span className="work-task-tree-name">{item.title}</span>
                <span className="work-task-tree-status">
                  {item.error
                    ? '格式有误'
                    : task?.activation.enabled
                      ? `下次 ${formatTime(task.activation.nextRunAt)}`
                      : enabledLabel(task)}
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

export function NewLongtermForm({ tab }: { tab: Tab }): React.ReactElement {
  const initial = tab.workTaskDraft?.resources.map((item) => item.path) ?? []
  const firstName = initial[0]?.split('/').pop() ?? ''
  const [title, setTitle] = useState(firstName ? `${firstName}定期检查` : '')
  const [duty, setDuty] = useState('')
  const [resources, setResources] = useState(initial.length ? initial.join('\n') : '')
  const [kind, setKind] = useState<LongtermSchedule['kind']>('weekly')
  const [time, setTime] = useState('09:00')
  const [weekdays, setWeekdays] = useState<number[]>([1])
  const [rules, setRules] = useState('只报告，不直接修改文件')
  const [folder, setFolder] = useState('任务/长期任务')
  const [busy, setBusy] = useState<null | 'trial' | 'create'>(null)
  const [error, setError] = useState<string | null>(null)
  const toast = useToastStore((state) => state.show)

  const submit = async (trialRun: boolean): Promise<void> => {
    setError(null)
    const paths = resources
      .split('\n')
      .map((line) =>
        line
          .trim()
          .replace(/^\.?\/+/, '')
          .replace(/\/+$/, ''),
      )
      .filter(Boolean)
    if (!title.trim()) return setError('请写一个名称')
    if (!duty.trim()) return setError('请写清楚它的职责')
    if (paths.length === 0) return setError('至少要有一个要看的资源')
    if (kind === 'weekly' && weekdays.length === 0) return setError('请选择每周哪几天运行')
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const schedule = buildSchedule(kind, time, weekdays, timezone)
    setBusy(trialRun ? 'trial' : 'create')
    try {
      const created = await window.cclinkStudio.workTask.createLongterm({
        folder: folder.trim() || undefined,
        title: title.trim(),
        duty: duty.trim(),
        resources: paths,
        schedule,
        rules: rules
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
        trialRun,
      })
      if (!created.success) throw new Error(created.error)
      const { snapshot, problem } = created.data
      useTabStore.getState().closeTab(tab.id)
      openWorkTaskTab(snapshot.path, title.trim())
      if (problem) toast(problem, 'error')
      else toast(trialRun ? '已创建并开始试运行' : '已创建，本机未启用', 'success')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="work-task-view">
      <form
        className="work-task-form"
        aria-label="新建周期值守"
        onSubmit={(event) => {
          event.preventDefault()
          void submit(true)
        }}
      >
        <h2>新建周期值守</h2>
        <label className="work-task-field">
          <span>名称</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
        </label>
        <label className="work-task-field">
          <span>职责</span>
          <textarea
            rows={3}
            value={duty}
            onChange={(e) => setDuty(e.target.value)}
            placeholder="它每次要检查什么，例如：确认主板 BOM 和坐标文件一致"
          />
        </label>
        <label className="work-task-field">
          <span>要看的资源（每行一个，只读）</span>
          <textarea rows={2} value={resources} onChange={(e) => setResources(e.target.value)} />
        </label>
        <ScheduleFields
          kind={kind}
          time={time}
          weekdays={weekdays}
          onKind={setKind}
          onTime={setTime}
          onWeekdays={setWeekdays}
        />
        <label className="work-task-field">
          <span>长期规则（每行一条）</span>
          <textarea rows={2} value={rules} onChange={(e) => setRules(e.target.value)} />
        </label>
        <label className="work-task-field">
          <span>放在文件夹</span>
          <input value={folder} onChange={(e) => setFolder(e.target.value)} />
        </label>
        <p className="muted">
          发现问题时：只通知你并写进运行记录。任务定义会随项目同步；在哪台电脑上运行由那台电脑自己启用。
        </p>
        {error && (
          <p className="work-task-error" role="alert">
            {error}
          </p>
        )}
        <div className="work-task-form-actions">
          <button type="submit" className="primary" disabled={busy !== null}>
            {busy === 'trial' ? '正在创建…' : '创建并试运行一次'}
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void submit(false)}>
            只创建
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => useTabStore.getState().closeTab(tab.id)}
          >
            取消
          </button>
        </div>
      </form>
    </div>
  )
}

export function ScheduleFields(props: {
  kind: LongtermSchedule['kind']
  time: string
  weekdays: number[]
  onKind: (kind: LongtermSchedule['kind']) => void
  onTime: (time: string) => void
  onWeekdays: (update: (list: number[]) => number[]) => void
}): React.ReactElement {
  const { kind, time, weekdays } = props
  return (
    <fieldset className="work-task-field longterm-schedule">
      <legend>什么时候运行</legend>
      <select
        aria-label="运行周期"
        value={kind}
        onChange={(e) => props.onKind(e.target.value as LongtermSchedule['kind'])}
      >
        <option value="daily">每天</option>
        <option value="weekdays">工作日</option>
        <option value="weekly">每周</option>
      </select>
      {kind === 'weekly' &&
        WEEKDAYS.map((label, day) => (
          <label key={day} className="longterm-weekday">
            <input
              type="checkbox"
              checked={weekdays.includes(day)}
              onChange={(e) =>
                props.onWeekdays((list) =>
                  e.target.checked ? [...list, day] : list.filter((item) => item !== day),
                )
              }
            />
            周{label}
          </label>
        ))}
      <input
        aria-label="运行时刻"
        type="time"
        value={time}
        onChange={(e) => props.onTime(e.target.value)}
      />
    </fieldset>
  )
}

export function buildSchedule(
  kind: LongtermSchedule['kind'],
  time: string,
  weekdays: number[],
  timezone: string,
): LongtermSchedule {
  return kind === 'weekly'
    ? { kind, time, weekdays: [...weekdays].sort(), timezone }
    : { kind, time, timezone }
}

/** 修改职责、计划、规则: the file is written first, then the scheduled task follows. */
function LongtermEdit({
  hash,
  path,
  properties,
  onDone,
}: {
  path: string
  hash: string
  properties: LongtermProperties
  onDone: () => void
}): React.ReactElement {
  const [expectedHash] = useState(hash)
  const schedule = properties.schedule
  const [duty, setDuty] = useState(properties.duty)
  const [kind, setKind] = useState<LongtermSchedule['kind']>(schedule.kind)
  const [time, setTime] = useState(schedule.time)
  const [weekdays, setWeekdays] = useState<number[]>(
    schedule.kind === 'weekly' ? [...schedule.weekdays] : [1],
  )
  const [rules, setRules] = useState(properties.rules.join('\n'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toast = useToastStore((state) => state.show)

  const save = async (): Promise<void> => {
    setError(null)
    if (!duty.trim()) return setError('请写清楚它的职责')
    if (kind === 'weekly' && weekdays.length === 0) return setError('请选择每周哪几天运行')
    setBusy(true)
    try {
      const result = await window.cclinkStudio.workTask.updateLongterm({
        expectedHash,
        path,
        duty: duty.trim(),
        schedule: buildSchedule(kind, time, weekdays, schedule.timezone),
        rules: rules
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      })
      if (!result.success) throw new Error(result.error)
      if (result.data.problem) toast(result.data.problem, 'error')
      else toast('已保存，定时调度已同步', 'success')
      onDone()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="work-task-form longterm-edit"
      aria-label="修改周期值守"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <label className="work-task-field">
        <span>职责</span>
        <textarea rows={3} value={duty} onChange={(e) => setDuty(e.target.value)} />
      </label>
      <ScheduleFields
        kind={kind}
        time={time}
        weekdays={weekdays}
        onKind={setKind}
        onTime={setTime}
        onWeekdays={setWeekdays}
      />
      <label className="work-task-field">
        <span>长期规则（每行一条）</span>
        <textarea rows={2} value={rules} onChange={(e) => setRules(e.target.value)} />
      </label>
      {error && (
        <p className="work-task-error" role="alert">
          {error}
        </p>
      )}
      <div className="work-task-form-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? '正在保存…' : '保存'}
        </button>
        <button type="button" disabled={busy} onClick={onDone}>
          取消
        </button>
      </div>
    </form>
  )
}

/** Markdown link target in a 运行记录 line, resolved against the task file's folder. */
function resultPath(taskPath: string, line: string): string | null {
  const match = line.match(/\]\(<([^>]+)>\)/)
  if (!match) return null
  const parts = taskPath.split('/').slice(0, -1)
  for (const part of match[1].split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  }
  return parts.join('/')
}

export function LongtermView({ tab, path }: { tab: Tab; path: string }): React.ReactElement {
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const root = localRoot(workspaceRef)
  const [snapshot, setSnapshot] = useState<LongtermSnapshotDto | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const scheduled = useScheduled(root)
  const toast = useToastStore((state) => state.show)
  const [editing, setEditing] = useState(false)

  const load = useCallback(async () => {
    const result = await window.cclinkStudio.workTask.readLongterm({ path })
    if (!result.success) return setLoadError(result.error)
    setLoadError(null)
    setSnapshot(result.data)
  }, [path])

  useEffect(() => {
    void load()
    const unsubscribe = window.cclinkStudio.workTask.onChanged((changed) => {
      if (changed === root) void load()
    })
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', onFocus)
    }
  }, [load, root])

  const document = snapshot?.document ?? null
  const taskId = document?.properties.scheduled_task ?? null
  const task = taskId ? scheduled.byId.get(taskId) : undefined
  const latestResult = useMemo(() => {
    if (!document) return null
    for (const line of [...document.runs].reverse()) {
      const target = resultPath(path, line.text)
      if (target) return target
    }
    return null
  }, [document, path])
  const running = task?.latestRun?.status === 'running' || task?.latestRun?.status === 'queued'

  const act = async (name: string, operation: () => Promise<void>): Promise<void> => {
    setBusy(name)
    try {
      await operation()
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
      void scheduled.refresh()
      void load()
    }
  }
  const setEnabled = (enabled: boolean): Promise<void> =>
    act('enable', async () => {
      if (!root || !taskId) return
      const result = await window.cclinkStudio.scheduledTasks.setEnabled({
        workspacePath: root,
        taskId,
        enabled,
      })
      if (!result.success) throw new Error(result.error?.message ?? '操作失败')
    })
  const runNow = (): Promise<void> =>
    act('run', async () => {
      if (!root || !taskId) return
      const result = await window.cclinkStudio.scheduledTasks.runNow({
        workspacePath: root,
        taskId,
      })
      if (!result.success) throw new Error(result.error?.message ?? '没有开始运行')
      toast('已开始运行，结束后运行记录会多一行', 'info')
    })

  if (loadError)
    return (
      <div className="work-task-view">
        <div className="work-task-broken" role="alert">
          <h2>无法读取这项周期值守</h2>
          <p>{loadError}</p>
        </div>
      </div>
    )
  if (!snapshot) return <div className="work-task-view work-task-loading">正在读取…</div>
  if (!document)
    return (
      <div className="work-task-view">
        <div className="work-task-broken" role="alert">
          <h2>任务文件格式有误，只读显示</h2>
          <p>
            {snapshot.error?.line ? `第 ${snapshot.error.line} 行：` : ''}
            {snapshot.error?.message}
          </p>
        </div>
      </div>
    )
  const { properties } = document

  return (
    <div className="work-task-view longterm-view" data-testid="longterm-view">
      <header className="work-task-header">
        <span className={`longterm-dot ${task?.activation.enabled ? 'on' : ''}`} />
        <h2 title={snapshot.relativePath}>{properties.title}</h2>
        <span className="work-task-chip">周期值守</span>
        <span className="work-task-chip longterm-enabled" role="status">
          {running ? '运行中' : enabledLabel(task)}
        </span>
        <span className="work-task-header-path">{snapshot.relativePath}</span>
      </header>
      <section className="work-task-top" style={{ flexBasis: '50%' }} aria-label="最近一次结果">
        <div className="work-task-subtabs" role="tablist" aria-label="资源">
          <button type="button" role="tab" aria-selected className="active">
            最近一次结果
          </button>
        </div>
        <div className="work-task-top-body">
          {latestResult ? (
            <MarkdownEditor
              key={latestResult}
              filePath={latestResult}
              tabId={`longterm:${tab.id}:${latestResult}`}
              embedded
            />
          ) : (
            <p className="work-task-empty">还没有运行结果。点下面的「立即运行一次」。</p>
          )}
        </div>
      </section>
      <section className="work-task-bottom longterm-bottom" aria-label="运行记录与设置">
        <div className="longterm-panels">
          <div>
            <h3>运行记录</h3>
            <ol className="work-task-records longterm-runs" aria-label="运行记录">
              {[...document.runs].reverse().map((run, index) => (
                <li key={index}>{run.text.replace(/\]\(<[^>]+>\)/, ']')}</li>
              ))}
            </ol>
          </div>
          {editing ? (
            <LongtermEdit
              hash={snapshot.hash}
              path={path}
              properties={properties}
              onDone={() => {
                setEditing(false)
                void load()
                void scheduled.refresh()
              }}
            />
          ) : (
            <dl className="work-task-details">
              <dt>职责</dt>
              <dd>{properties.duty}</dd>
              <dt>什么时候运行</dt>
              <dd>{describeLongtermSchedule(properties.schedule)}</dd>
              <dt>本机</dt>
              <dd>
                {enabledLabel(task)}
                {task?.activation.enabled && <> · 下次 {formatTime(task.activation.nextRunAt)}</>}
                {task?.latestRun && (
                  <>
                    <br />
                    最近一次：{RUN_STATUS[task.latestRun.status] ?? task.latestRun.status}（
                    {formatTime(task.latestRun.finishedAt ?? task.latestRun.createdAt)}）
                  </>
                )}
              </dd>
              <dt>资源（只读）</dt>
              <dd>{properties.resources.map((r) => r.path).join('、')}</dd>
              {properties.rules.length > 0 && (
                <>
                  <dt>规则</dt>
                  <dd>{properties.rules.join('；')}</dd>
                </>
              )}
              <dt>操作</dt>
              <dd className="longterm-actions">
                {!taskId ? (
                  <span className="muted">没有登记定时任务，见运行记录里的原因</span>
                ) : task?.activation.enabled ? (
                  <>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy !== null || running}
                      onClick={() => void runNow()}
                    >
                      {running ? '运行中…' : '立即运行一次'}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void setEnabled(false)}
                    >
                      在本机停用
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy !== null || !task}
                    onClick={() => void setEnabled(true)}
                  >
                    在本机启用
                  </button>
                )}
                <button type="button" disabled={busy !== null} onClick={() => setEditing(true)}>
                  修改职责和计划
                </button>
              </dd>
            </dl>
          )}
        </div>
      </section>
    </div>
  )
}
