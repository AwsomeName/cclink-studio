import { openLocalFile } from '../local-browse/open-local-path'
import { workTaskModes, WORK_TASK_MODE_LABEL } from '@shared/work-task/work-task-file'
import { openSetup } from './custom/mode-library'
import { ScheduleFields, buildSchedule } from './Longterm'
import { ProjectDiff } from './ProjectDiff'
import { ProjectExecutionCard, executionLabel } from './ProjectExecutionCard'
import { useEffect, useRef, useState } from 'react'
import type { ProjectAffairSnapshot } from '@shared/work-task/project-affair'
import { useTabStore, useWorkspaceStore, useUIStore } from '../../stores'
import type { Tab } from '../../types'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { openNewWorkTaskForm, openWorkTaskTab, showWorkTaskConversation } from './work-task-actions'
import './project-affair.css'

type Draft = NonNullable<Tab['workTaskDraft']>['affair']
function draftFor(tab: Tab, affair: Draft) {
  useTabStore
    .getState()
    .setWorkTaskDraft(tab.id, affair ? { resources: [], kind: 'affair', affair } : undefined)
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function NewProjectAffairForm({ tab }: { tab: Tab }) {
  const draft = tab.workTaskDraft?.affair
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const schedule = draft?.schedule
  const days = schedule?.kind === 'weekly' ? schedule.weekdays : [1]
  const create = async () => {
    const intent = captureWorkbenchIntent(tab.workspaceRef)
    if (!intent.current() || ref.kind !== 'local' || busy) return
    setBusy(true)
    try {
      const result = await window.cclinkStudio.workTask.createProjectAffair({
        root: ref.path,
        title: draft?.title ?? '',
        goal: draft?.goal ?? '',
        acceptance: draft?.acceptance ?? '',
        schedule,
        codePaths: draft?.codePaths?.trim() || undefined,
      })
      if (!result.success) throw Error(result.error)
      if (!intent.workspaceCurrent()) return
      const active = intent.current()
      useTabStore.getState().closeTab(tab.id)
      if (active) openWorkTaskTab(result.data.path, result.data.title)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="work-task-form"
      onSubmit={(e) => {
        e.preventDefault()
        void create()
      }}
    >
      <h2>新建交办</h2>
      <details>
        <summary>用专业视图新建工作</summary>
        <div className="work-task-form-actions" style={{ flexWrap: 'wrap' }}>
          {workTaskModes.map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={busy || ref.kind !== 'local'}
              onClick={() =>
                mode === 'custom'
                  ? openSetup()
                  : openNewWorkTaskForm([], mode, {
                      lockMode: true,
                      label: WORK_TASK_MODE_LABEL[mode],
                    })
              }
            >
              {WORK_TASK_MODE_LABEL[mode]}
            </button>
          ))}
        </div>
        <small>专业工作保留原文件、会话与验收流程，创建后也可从项目交办打开。</small>
      </details>
      <p className="muted">
        保存在当前项目的「交办」目录。创建后可在右栏讨论方案。要推进调研，请将原文放入该交办的「证据」目录并确认方案。
      </p>
      <label className="work-task-field">
        <span>标题</span>
        <input
          required
          maxLength={80}
          value={draft?.title ?? ''}
          onChange={(e) => draftFor(tab, { ...draft, title: e.target.value })}
          placeholder="例如，镜片透过率对比"
        />
      </label>
      <label className="work-task-field">
        <span>要做什么</span>
        <textarea
          required
          rows={5}
          maxLength={12000}
          value={draft?.goal ?? ''}
          onChange={(e) => draftFor(tab, { ...draft, goal: e.target.value })}
          placeholder="写下目标、资料来源和期望的产出"
        />
      </label>
      <label className="work-task-field">
        <span>验收清单（每行一项）</span>
        <textarea
          rows={4}
          maxLength={4000}
          value={draft?.acceptance ?? ''}
          onChange={(e) => draftFor(tab, { ...draft, acceptance: e.target.value })}
          placeholder="可以稍后在方案里补充"
        />
      </label>
      <label>
        <input
          type="checkbox"
          disabled={!!draft?.codePaths?.trim()}
          checked={!!schedule}
          onChange={(e) =>
            draftFor(tab, {
              ...draft,
              schedule: e.target.checked
                ? buildSchedule(
                    'weekly',
                    '09:00',
                    [1],
                    Intl.DateTimeFormat().resolvedOptions().timeZone,
                  )
                : undefined,
            })
          }
        />
        周期交办
      </label>
      {schedule ? (
        <>
          <ScheduleFields
            kind={schedule.kind}
            time={schedule.time}
            weekdays={days}
            onKind={(kind) =>
              draftFor(tab, {
                ...draft,
                schedule: buildSchedule(kind, schedule.time, days, schedule.timezone),
              })
            }
            onTime={(time) => draftFor(tab, { ...draft, schedule: { ...schedule, time } })}
            onWeekdays={(update) =>
              draftFor(tab, {
                ...draft,
                schedule: buildSchedule('weekly', schedule.time, update(days), schedule.timezone),
              })
            }
          />
          <small>
            时区 {schedule.timezone} · 周期只读调研，创建后可先试跑。定时执行需在本机启用。
          </small>
        </>
      ) : (
        <label className="work-task-field">
          <span>隔离改代码 · 允许修改的文件（调研请留空）</span>
          <textarea
            rows={2}
            maxLength={2000}
            value={draft?.codePaths ?? ''}
            placeholder="每行一个 Git 已跟踪的源码路径，例如 src/sort.ts"
            onChange={(e) => draftFor(tab, { ...draft, codePaths: e.target.value })}
          />
          <small>
            基于 HEAD 检出，运行 package.json 的 typecheck 和 test。审阅后由你确认合入。
          </small>
        </label>
      )}
      {error && (
        <p role="alert" className="work-task-error">
          {error}
        </p>
      )}
      <div className="work-task-form-actions">
        <button
          className="primary"
          disabled={
            busy ||
            !!(schedule && (!schedule.time || !days.length)) ||
            ref.kind !== 'local' ||
            !draft?.title?.trim() ||
            !draft.goal?.trim()
          }
        >
          创建交办
        </button>
      </div>
    </form>
  )
}

export function ProjectAffairView({ tab, path }: { tab: Tab; path: string }) {
  const [task, setTask] = useState<ProjectAffairSnapshot>()
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [section, select] = useState<'方案' | '进度' | '记录' | '产出' | '变更 Diff'>('方案')
  const [busy, setBusy] = useState(false)
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const root = ref.kind === 'local' ? ref.path : null
  const generation = useRef(0)
  const draft = tab.workTaskDraft?.affair?.plan
  const conflict = !!draft && !!task && (draft.id !== task.id || draft.hash !== task.hash)
  const refresh = async () => {
    const id = ++generation.current
    try {
      const data = await window.cclinkStudio.workTask.readProjectAffair({ path })
      if (!data.success) throw Error(data.error)
      if (id === generation.current) {
        setTask(data.data)
        setError('')
      }
    } catch (e) {
      if (id === generation.current) setError(message(e))
    }
  }
  const discuss = async (title: string) => {
    try {
      await showWorkTaskConversation(path, title, {
        create: true,
        current: () => useTabStore.getState().activeTabId === tab.id,
      })
    } catch (e) {
      setNote('会话打开失败：' + message(e))
    }
  }
  useEffect(() => {
    if (!root) return
    useUIStore.getState().showPanel('handoffs')
    void refresh()
    void discuss(tab.title)
    const off = window.cclinkStudio.workTask.onChanged((changed) => {
      if (changed === root) void refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      generation.current++
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [root, path, tab.id])
  const save = async () => {
    if (!draft || busy || conflict || error) return
    setBusy(true)
    try {
      const result = await window.cclinkStudio.workTask.saveProjectPlan({
        path,
        id: draft.id,
        expectedHash: draft.hash,
        plan: draft.text,
      })
      if (!result.success) throw Error(result.error)
      if (result.data.plan !== draft.text || result.data.id !== draft.id)
        throw Error('保存期间文件再次变化，请核对')
      if (
        useTabStore.getState().tabs.find((t) => t.id === tab.id)?.workTaskDraft?.affair?.plan ===
        draft
      )
        draftFor(tab, undefined)
      setTask(result.data)
      void refresh()
      setNote(result.data.warning ?? '方案已保存')
    } catch (e) {
      setNote(message(e))
      void refresh()
    } finally {
      setBusy(false)
    }
  }
  if (!root) return <p>请切回原本地项目。</p>
  return (
    <section className="project-affair" aria-label="项目交办">
      <header>
        <strong>{task?.title ?? tab.title}</strong>
        <span>{task?.execution ? executionLabel(task.execution) : '手动讨论'}</span>
        <button onClick={() => void refresh()}>刷新</button>
        <button disabled={!task || !!error} onClick={() => void discuss(tab.title)}>
          在右栏讨论
        </button>
      </header>
      {error && (
        <p role="alert" className="work-task-error">
          {error}
        </p>
      )}
      {task && (
        <>
          <ProjectExecutionCard
            key={task.id}
            task={task}
            disabled={!!draft || busy || !!error}
            refresh={refresh}
            openReport={() => select(task.execution?.code ? '变更 Diff' : '产出')}
          />
          <details>
            <summary>你的原话</summary>
            <pre>{task.goal}</pre>
          </details>
          {!!task.legacyFiles?.length && (
            <details open={section === '产出'}>
              <summary>迁移前的资料与交付物（{task.legacyFiles.length}）</summary>
              <div className="affair-actions">
                {task.legacyFiles.map((file) => (
                  <button
                    key={file.path}
                    onClick={() =>
                      void openLocalFile(file.path, { workspaceOnly: true }).catch((e) =>
                        setNote(message(e)),
                      )
                    }
                  >
                    {file.label}
                  </button>
                ))}
              </div>
            </details>
          )}
          <nav>
            {(['方案', '进度', '记录', task.execution?.code ? '变更 Diff' : '产出'] as const).map(
              (t) => (
                <button key={t} aria-pressed={section === t} onClick={() => select(t)}>
                  {t === '进度' && task.execution?.period ? '进度与轮次' : t}
                </button>
              ),
            )}
          </nav>
          {section === '变更 Diff' ? (
            <ProjectDiff
              key={task.execution?.revision}
              task={task}
              refresh={refresh}
              disabled={!!draft || !!error || busy}
            />
          ) : section === '方案' ? (
            <>
              <div className="project-affair-tools">
                <code>{task.relativePath.replace(/事务\.md$/, '方案.md')}</code>
                <span>{draft ? '未保存' : '已保存'}</span>
                <button
                  disabled={!draft || busy}
                  onClick={() => {
                    draftFor(tab, undefined)
                    setNote('')
                  }}
                >
                  {conflict ? '采用磁盘版本' : '还原'}
                </button>
                <button
                  className="primary"
                  onClick={() => void save()}
                  disabled={!!error || busy || !draft?.text.trim() || conflict}
                >
                  保存方案
                </button>
              </div>
              {conflict && (
                <div role="alert">
                  磁盘版本已变化，原稿保留在编辑区。请核对后再保存。
                  <details open>
                    <summary>磁盘版本</summary>
                    <pre>{task.plan}</pre>
                  </details>
                  {draft.id === task.id && (
                    <button onClick={() => draftFor(tab, { plan: { ...draft, hash: task.hash } })}>
                      保留我的编辑，以磁盘版本为基准
                    </button>
                  )}
                </div>
              )}
              <textarea
                aria-label="方案.md"
                spellCheck={false}
                readOnly={busy || !!error}
                maxLength={40000}
                value={draft?.text ?? task.plan}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                    e.preventDefault()
                    e.stopPropagation()
                    void save()
                  }
                }}
                onChange={(e) => {
                  setNote('')
                  draftFor(
                    tab,
                    e.target.value === task.plan
                      ? undefined
                      : {
                          plan: {
                            id: draft?.id ?? task.id,
                            hash: draft?.hash ?? task.hash,
                            text: e.target.value,
                          },
                        },
                  )
                }}
              />
              <small>右栏每次发送时读取已保存的方案。讨论不会启动执行或改变验收状态。</small>
            </>
          ) : (
            <pre>
              {section === '进度' &&
                task.execution?.period?.rounds.map((r) => (
                  <div key={r.number}>
                    <strong>
                      第 {r.number} 轮 ·{' '}
                      {
                        { manual: '手动试跑', scheduled: '定时触发', 'catch-up': '启动补跑' }[
                          r.trigger
                        ]
                      }
                    </strong>
                    　{new Date(r.time).toLocaleString()}
                    <br />
                    {r.message} {r.output && <code>{r.output}</code>}
                  </div>
                ))}
              {section === '记录'
                ? task.history
                : section === '产出'
                  ? (task.execution?.report ?? '当前版本还没有通过验收的报告。')
                  : task.progress}
            </pre>
          )}
          <small>
            产出目录　{task.relativePath.replace(/事务\.md$/, task.execution?.output ?? '产出/')}
          </small>
        </>
      )}
      {note && <p role="status">{note}</p>}
    </section>
  )
}
