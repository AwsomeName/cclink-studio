import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useState } from 'react'
import {
  WORK_TASK_MODE_LABEL,
  workTaskModes,
  type WorkTaskMode,
} from '@shared/work-task/work-task-file'
import { useTabStore } from '../../stores'
import { useToastStore } from '../../components/common/Toast'
import type { Tab } from '../../types'
import { openWorkTaskTab, startWorkTaskRun, type WorkTaskDraftResource } from './work-task-actions'
import { useWorkspaceStore } from '../../stores'
import {
  EMPTY_PUBLISHING_DRAFT,
  PublishingFields,
  createHeldPublishingAffair,
  type PublishingDraft,
} from './Publishing'
import { launchArticlePublishing } from '../article-publishing/launch-article-publishing'
import { workModeForMode } from './work-modes'

/** Modes that work in this build; the rest are listed but not yet selectable. */
const READY_MODES = new Set<WorkTaskMode>([
  'writing',
  'board-check',
  'publishing',
  'part-edit',
  'ai-video',
])

const DEFAULT_GOAL: Partial<Record<WorkTaskMode, string>> = {
  'board-check':
    '检查这块板子的生产资料（Gerber、BOM、坐标、PCB），把结论和每个问题（写明位号）写进检查报告。',
  publishing: '把这篇文章发到平台，保存草稿并核验后等我决定。',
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
  const [folder, setFolder] = useState('任务/短工作')
  const [resources, setResources] = useState<WorkTaskDraftResource[]>(
    initial.length ? initial : [{ path: '', access: 'write' }],
  )
  const [busy, setBusy] = useState<null | 'start' | 'draft'>(null)
  const [publishing, setPublishing] = useState<PublishingDraft>(EMPTY_PUBLISHING_DRAFT)
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const root = workspaceRef.kind === 'local' ? workspaceRef.path.replace(/\/+$/, '') : null
  const articlePath = resources.find((item) => /\.md$/i.test(item.path.trim()))?.path.trim()
  const articleAbsolute =
    root && articlePath ? `${root}/${articlePath.replace(/^\.?\/+/, '')}` : null
  const [error, setError] = useState<string | null>(null)

  const update = (index: number, patch: Partial<WorkTaskDraftResource>): void =>
    setResources((list) => list.map((item, i) => (i === index ? { ...item, ...patch } : item)))

  const submit = async (start: boolean): Promise<void> => {
    setError(null)
    const cleaned = resources
      .map((item) => ({ ...item, path: item.path.trim().replace(/^\.?\/+/, '') }))
      .filter((item) => item.path)
    if (!title.trim()) return setError('请写一个标题')
    if (start && !goal.trim()) return setError('请写清楚要做什么')
    const isPublishing = mode === 'publishing'
    if (isPublishing && (!articleAbsolute || cleaned.length !== 1))
      return setError('文章发布只需要一个资源：要发布的那篇 Markdown')
    if (mode === 'part-edit' && cleaned.filter((item) => item.access === 'write').length !== 1)
      return setError('零件修改需要且只能有一个可写资源：要修改的零件目录（含 model.step）')
    if (mode === 'ai-video' && cleaned.filter((item) => item.access === 'write').length !== 1)
      return setError('AI 视频需要且只能有一个可写资源：视频工程文件夹（含 video-project.json）')
    if (start && !isPublishing && !cleaned.some((item) => item.access === 'write'))
      return setError('至少要有一个可写资源，Agent 才能动手')
    // The article is only read; the platform page is the publishing task's own.
    const taskResources = isPublishing
      ? cleaned.map((item) => ({ ...item, access: 'read' as const }))
      : cleaned
    const intent = captureWorkbenchIntent(workspaceRef)
    if (!intent.current()) return
    setBusy(start ? 'start' : 'draft')
    try {
      const created = await window.cclinkStudio.workTask.create({
        folder: folder.trim() || undefined,
        title: title.trim(),
        goal: goal.trim(),
        mode,
        resources: taskResources,
        requirements: doneWhen.trim() ? [{ done_when: doneWhen.trim() }] : [],
      })
      if (!created.success) throw new Error(created.error)
      if (!intent.current()) return
      const path = created.data.path
      const name = created.data.document?.properties.title ?? title.trim()
      if (isPublishing) {
        const affairId = await createHeldPublishingAffair(
          workspaceRef,
          articleAbsolute!,
          publishing,
        )
        if (!intent.workspaceCurrent()) return
        const bound = await window.cclinkStudio.workTask.bindAffair({ path, affairId })
        if (!bound.success) throw new Error(bound.error)
        if (!intent.current()) return
        useTabStore.getState().closeTab(tab.id)
        openWorkTaskTab(path, name)
        if (start) {
          const launch = captureWorkbenchIntent(workspaceRef)
          const snapshot = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
          if (!launch.current()) return
          const affair = snapshot.success
            ? snapshot.data.affairs.find((item) => item.id === affairId)
            : undefined
          if (!affair)
            throw new Error('发布任务已创建，但没有读到它；请在「文章发布」的工作列表里点「开始」')
          await launchArticlePublishing(workspaceRef, affair, { revealPanel: true })
        }
        return
      }
      useTabStore.getState().closeTab(tab.id)
      openWorkTaskTab(path, name)
      if (start) await startWorkTaskRun(path, name, '请开始这件工作。')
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
      aria-label={modeLocked ? `新建${entryLabel}` : '新建工作'}
      onSubmit={(event) => {
        event.preventDefault()
        void submit(true)
      }}
    >
      <h2>{modeLocked ? `新建${entryLabel}` : '新建工作'}</h2>
      <p className="muted">
        单次工作：只做一个具体步骤，做完就结束。它会保存为项目里的一个 .work.md 文件，进
        Git、可以换电脑继续。
      </p>

      <label className="work-task-field">
        <span>标题</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus />
      </label>

      {modeLocked ? null : (
        <fieldset className="work-task-field">
          <legend>做法</legend>
          <div className="work-task-modes">
            {workTaskModes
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

      {mode === 'publishing' && (
        <PublishingFields
          workspaceRef={workspaceRef}
          markdownPath={articleAbsolute}
          value={publishing}
          onChange={setPublishing}
        />
      )}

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
        <p className="muted">
          Agent 只能修改「可写」资源，其他文件一律被拒绝；命令行在单次工作中不可用。
        </p>
      </fieldset>

      <label className="work-task-field">
        <span>完成标准（可选）</span>
        <input value={doneWhen} onChange={(e) => setDoneWhen(e.target.value)} maxLength={300} />
      </label>

      <label className="work-task-field">
        <span>保存到文件夹</span>
        <input value={folder} onChange={(e) => setFolder(e.target.value)} />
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
