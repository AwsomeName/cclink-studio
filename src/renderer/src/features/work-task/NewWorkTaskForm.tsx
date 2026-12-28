import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useState } from 'react'
import { WORK_TASK_MODE_LABEL, type WorkTaskMode } from '@shared/work-task/work-task-file'
import { useTabStore } from '../../stores'
import { useToastStore } from '../../components/common/Toast'
import type { Tab } from '../../types'
import { openWorkTaskTab, startWorkTaskRun, type WorkTaskDraftResource } from './work-task-actions'
import { useWorkspaceStore } from '../../stores'
import { creatableWorkModes, workModeForMode } from './work-modes'

/** Modes that work in this build; the rest are listed but not yet selectable. */
const READY_MODES = new Set<WorkTaskMode>(['writing', 'board-check', 'part-edit', 'ai-video'])

const DEFAULT_GOAL: Partial<Record<WorkTaskMode, string>> = {
  'board-check':
    '检查这块板子的生产资料（Gerber、BOM、坐标、PCB），把结论和每个问题（写明位号）写进检查报告。',
  'part-edit': '',
}

/**
 * The new-task form shown in the main area (not a dialog). The task file is written only when you
 * press 开始 or 存为草稿.
 */
export function NewWorkTaskForm({ tab }: { tab: Tab }): React.ReactElement {
  const initial = tab.workTaskDraft?.resources ?? []
  const initialMode = tab.workTaskDraft?.mode ?? 'writing'
  const modeLocked = tab.workTaskDraft?.lockMode === true
  const entryLabel = workModeForMode(initialMode)?.label ?? WORK_TASK_MODE_LABEL[initialMode]
  const firstName =
    initial[0]?.path
      .split('/')
      .pop()
      ?.replace(/\.[^.]+$/, '') ?? ''
  const verb =
    initialMode === 'board-check'
      ? '检查'
      : initialMode === 'part-edit' || initialMode === 'ai-video'
        ? '修改'
        : '整理'
  const [title, setTitle] = useState(firstName ? `${verb}${firstName}` : '')
  const [mode, setMode] = useState<WorkTaskMode>(initialMode)
  const [goal, setGoal] = useState(DEFAULT_GOAL[initialMode] ?? '')
  const [doneWhen, setDoneWhen] = useState('')
  const [folder, setFolder] = useState('')
  const [resources, setResources] = useState<WorkTaskDraftResource[]>(
    initial.length ? initial : [{ path: '', access: 'write' }],
  )
  const [busy, setBusy] = useState<null | 'start' | 'draft'>(null)
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const [error, setError] = useState<string | null>(null)

  if (mode === 'publishing')
    return <p className="work-task-empty">已停止新建文章发布短工作。已有工作可从原文件打开。</p>

  const update = (index: number, patch: Partial<WorkTaskDraftResource>): void =>
    setResources((list) => list.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  const submit = async (start: boolean): Promise<void> => {
    setError(null)
    const cleaned = resources
      .map((item) => ({ ...item, path: item.path.trim().replace(/^\.?\/+/, '') }))
      .filter((item) => item.path)
    if (!title.trim()) return setError('请写一个标题')
    if (start && !goal.trim()) return setError('请写清楚要做什么')
    if (mode === 'part-edit' && cleaned.filter((item) => item.access === 'write').length !== 1)
      return setError('零件修改需要且只能有一个可写资源：要修改的零件目录（含 model.step）')
    if (mode === 'ai-video' && cleaned.filter((item) => item.access === 'write').length !== 1)
      return setError('AI 视频需要且只能有一个可写资源：视频工程文件夹（含 video-project.json）')
    if (start && !cleaned.some((item) => item.access === 'write'))
      return setError('至少要有一个可写资源，Agent 才能动手')
    const intent = captureWorkbenchIntent(workspaceRef)
    if (!intent.current()) return
    setBusy(start ? 'start' : 'draft')
    try {
      const created = await window.cclinkStudio.workTask.create({
        folder: folder.trim() || undefined,
        title: title.trim(),
        goal: goal.trim(),
        mode,
        resources: cleaned,
        requirements: doneWhen.trim() ? [{ done_when: doneWhen.trim() }] : [],
      })
      if (!created.success) throw new Error(created.error)
      if (!intent.current()) return
      const path = created.data.path
      const name = created.data.document?.properties.title ?? title.trim()
      useTabStore.getState().closeTab(tab.id)
      openWorkTaskTab(path, name)
      if (start) await startWorkTaskRun(path, name, '请开始这项任务。')
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure)
      setError(message)
      useToastStore.getState().show(message, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <form
      className="work-task-form"
      aria-label={modeLocked ? `新建${entryLabel}` : '使用能力'}
      onSubmit={(event) => {
        event.preventDefault()
        void submit(true)
      }}
    >
      <h2>{modeLocked ? `新建${entryLabel}` : '使用能力'}</h2>
      <p className="muted">
        每次使用能力都会在项目里保存一个 .work.md 任务文件，可通过 Git 同步到其他电脑继续。
      </p>

      <label className="work-task-field">
        <span>标题</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus />
      </label>

      {modeLocked ? null : (
        <fieldset className="work-task-field">
          <legend>选择能力</legend>
          <div className="work-task-modes">
            {creatableWorkModes
              .filter((value) => value !== 'custom')
              .map((value) => (
                <label key={value} className={READY_MODES.has(value) ? '' : 'disabled'}>
                  <input
                    type="radio"
                    name="mode"
                    value={value}
                    checked={mode === value}
                    disabled={!READY_MODES.has(value)}
                    onChange={() => setMode(value)}
                  />
                  {WORK_TASK_MODE_LABEL[value]}
                  {!READY_MODES.has(value) && <small>即将推出</small>}
                </label>
              ))}
          </div>
        </fieldset>
      )}

      <label className="work-task-field">
        <span>要做什么</span>
        <textarea
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          rows={5}
          placeholder={
            mode === 'part-edit'
              ? '例如：右边加宽 5 mm，四个安装孔位置不变。'
              : mode === 'ai-video'
                ? '例如：续航那个镜头缩到 4 秒，字幕改短；其他镜头不动。'
                : '例如：把需求说明整理成三段：背景、要求、验收。'
          }
        />
      </label>

      <fieldset className="work-task-field">
        <legend>资源（项目内路径）</legend>
        {resources.map((item, index) => (
          <div className="work-task-resource-row" key={index}>
            <input
              aria-label={`资源 ${index + 1} 路径`}
              value={item.path}
              placeholder="需求说明.md"
              onChange={(e) => update(index, { path: e.target.value })}
            />
            <select
              aria-label={`资源 ${index + 1} 权限`}
              value={item.access}
              onChange={(e) => update(index, { access: e.target.value as 'read' | 'write' })}
            >
              <option value="write">可写</option>
              <option value="read">只读</option>
            </select>
            <button
              type="button"
              aria-label={`移除资源 ${index + 1}`}
              onClick={() => setResources((list) => list.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="work-task-link"
          onClick={() => setResources((list) => [...list, { path: '', access: 'read' }])}
        >
          + 添加资源
        </button>
        <p className="muted">Agent 只能修改「可写」资源，运行能力时不能使用命令行。</p>
      </fieldset>

      <label className="work-task-field">
        <span>完成标准（可选）</span>
        <input value={doneWhen} onChange={(e) => setDoneWhen(e.target.value)} maxLength={300} />
      </label>

      <label className="work-task-field">
        <span>保存到文件夹</span>
        <input
          placeholder="留空使用项目默认目录"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
      </label>

      {error && (
        <p className="work-task-error" role="alert">
          {error}
        </p>
      )}
      <div className="work-task-form-actions">
        <button type="submit" className="primary" disabled={busy !== null}>
          {busy === 'start' ? '正在开始…' : '开始'}
        </button>
        <button type="button" disabled={busy !== null} onClick={() => void submit(false)}>
          {busy === 'draft' ? '正在保存…' : '存为草稿'}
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
  )
}
