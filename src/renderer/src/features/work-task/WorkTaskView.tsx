import { isProjectAffairPath } from '@shared/work-task/project-affair'
import { ProjectAffairView, NewProjectAffairForm } from './ProjectAffairView'
import { CustomWorkbench } from './custom/CustomWorkbench'
import { benchTag } from '@shared/cad/cable-bench'
import { gitStep } from './git-step'
import { lastFit, savedSteps } from '@shared/cad/speaker-fit'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  WORK_TASK_MODE_LABEL,
  WORK_TASK_STATUS_LABEL,
  type WorkTaskStatus,
} from '@shared/work-task/work-task-file'
import type { WorkTaskSnapshotDto } from '@shared/ipc/work-task'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { useTabStore, useWorkspaceStore, useUIStore } from '../../stores'
import { useToastStore } from '../../components/common/Toast'
import { MarkdownEditor } from '../../components/workbench/MarkdownEditor'
import type { Tab } from '../../types'
import { NewWorkTaskForm } from './NewWorkTaskForm'
import { BoardCheckResults, BoardTop, useBoardCheck } from './BoardCheck'
import { LongtermView, NewLongtermForm } from './Longterm'
import { PublishingStrip, PublishingTop, usePublishingAffair } from './Publishing'
import { PartEditSteps, PartEditTop, partEditSteps, usePartEdit } from './PartEdit'
import { AiVideoChanges, AiVideoTop, aiVideoSteps, useAiVideo, useAutoRender } from './AiVideo'
import { isLongtermPath } from '@shared/work-task/longterm-task-file'
import { workModeForMode } from './work-modes'
import { StatusDot } from './ShortWorkSidebar'
import { showWorkTaskConversation, startWorkTaskRun } from './work-task-actions'
import './work-task.css'

type BottomTab = 'progress' | 'details' | 'records' | 'source'
const SPLIT_KEY = 'cclink-studio.work-task.split'
/** The board view's subtab id in 板子检查 (not a resource path). */
const BOARD_TAB = ':board'
/** The 3D view's subtab id in 零件修改. */
const PART_TAB = ':part'
/** The video preview's subtab id in AI 视频. */
const VIDEO_TAB = ':video'

interface ResourceDiff {
  path: string
  content: string
  note: string | null
}

const STEPS: Array<{
  key: string
  label: string
  doneAt: WorkTaskStatus[]
  activeAt: WorkTaskStatus[]
}> = [
  {
    key: 'define',
    label: '写好要做什么',
    doneAt: ['running', 'waiting', 'done'],
    activeAt: ['draft'],
  },
  { key: 'agent', label: 'Agent 修改可写资源', doneAt: ['waiting', 'done'], activeAt: ['running'] },
  { key: 'confirm', label: '你确认结果', doneAt: ['done'], activeAt: ['waiting'] },
]

/** Hunks only: Git's file header repeats the path (escaped for non-ASCII) and adds nothing. */
function diffBody(content: string): string[] {
  const lines = content.split('\n')
  const first = lines.findIndex((line) => line.startsWith('@@'))
  return first === -1 ? lines : lines.slice(first)
}

export function WorkTaskView({ tab }: { tab: Tab }): React.ReactElement {
  if (tab.filePath && isProjectAffairPath(tab.filePath))
    return <ProjectAffairView key={tab.id} tab={tab} path={tab.filePath} />
  if (!tab.filePath && tab.workTaskDraft?.kind === 'affair')
    return <NewProjectAffairForm tab={tab} />
  if (!tab.filePath && tab.workTaskDraft?.kind === 'custom') return <CustomWorkbench tab={tab} />
  if (!tab.filePath)
    return tab.workTaskDraft?.kind === 'longterm' ? (
      <NewLongtermForm tab={tab} />
    ) : (
      <NewWorkTaskForm tab={tab} />
    )
  if (isLongtermPath(tab.filePath))
    return <LongtermView key={tab.filePath} tab={tab} path={tab.filePath} />
  return <WorkTaskDetail key={tab.filePath} tab={tab} path={tab.filePath} />
}

function readSplit(): number {
  try {
    const value = Number(localStorage.getItem(SPLIT_KEY))
    return value >= 0.15 && value <= 0.85 ? value : 0.55
  } catch {
    return 0.55
  }
}

function WorkTaskDetail({ tab, path }: { tab: Tab; path: string }): React.ReactElement {
  const workspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const root = workspaceRef.kind === 'local' ? workspaceRef.path : null
  const [snapshot, setSnapshot] = useState<WorkTaskSnapshotDto | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [raw, setRaw] = useState<string>('')
  const [bottom, setBottom] = useState<BottomTab>('progress')
  const [resource, setResource] = useState<string | null>(null)
  const [split, setSplit] = useState(readSplit)
  const [bottomCollapsed, setBottomCollapsed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [diffs, setDiffs] = useState<ResourceDiff[] | null>(null)
  const [goalDraft, setGoalDraft] = useState<{ text: string; hash: string } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const toast = useToastStore((state) => state.show)
  const request = useRef(0)

  const load = useCallback(async () => {
    const ticket = ++request.current
    const result = await window.cclinkStudio.workTask.read({ path })
    if (ticket !== request.current) return
    if (!result.success) {
      setLoadError(result.error)
      return
    }
    setLoadError(null)
    setSnapshot(result.data)
    const file = await window.cclinkStudio.fs.readFile(path).catch(() => null)
    if (ticket !== request.current) return
    setRaw(file && file.encoding === 'utf-8' ? file.content : '')
    const title = result.data.document?.properties.title
    if (title && title !== tab.title) useTabStore.getState().updateTabTitle(tab.id, title)
  }, [path, tab.id, tab.title])

  useEffect(() => {
    void load()
    const onFocus = (): void => void load()
    window.addEventListener('focus', onFocus)
    const unsubscribe = window.cclinkStudio.workTask.onChanged((changedRoot) => {
      if (changedRoot === root) void load()
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      unsubscribe()
    }
  }, [load, root])

  const document = snapshot?.document ?? null
  const properties = document?.properties ?? null
  const status = properties?.status ?? null
  const resources = properties?.resources ?? []
  const writable = resources.filter((item) => item.access === 'write')
  const isBoard = properties?.mode === 'board-check'
  const isPublishing = properties?.mode === 'publishing'
  const isActive = useTabStore((s) => s.activeTabId === tab.id)
  const isPart = properties?.mode === 'part-edit'
  const commitStep = gitStep(status, snapshot?.git)
  const part = usePartEdit(path, root, writable[0]?.path ?? null, snapshot?.hash ?? '', isPart)
  const partSteps = isPart ? partEditSteps(status, part, snapshot?.git) : []
  const accepted =
    !properties?.assembly ||
    (savedSteps(document?.records ?? []).at(-1)?.revision === part.after?.revision?.id &&
      !!part.after?.revision)
  const partVerified = partSteps.find((step) => step.key === 'verify')?.state === 'done'
  const isVideo = properties?.mode === 'ai-video'
  const video = useAiVideo(path, root, writable[0]?.path ?? null, snapshot?.hash ?? '', isVideo)
  const autoRender = useAutoRender(video, root, isVideo ? status : null)
  const videoSteps = isVideo ? aiVideoSteps(status, video, autoRender.error, snapshot?.git) : []
  const videoRendered = videoSteps.find((step) => step.key === 'render')?.state === 'done'
  const videoRenderStuck = ['failed', 'pending'].includes(
    videoSteps.find((step) => step.key === 'render')?.state ?? '',
  )
  const publishing = usePublishingAffair(path, workspaceRef, isPublishing)
  // The publishing page takes the space; 详情/记录 stay one click away below the strip.
  useEffect(() => {
    if (isPart && writable[0]?.path.startsWith('产品设计/')) {
      setBottomCollapsed(true)
      return
    }
    if (!isPublishing) return
    setBottomCollapsed(true)
    setBottom('records')
  }, [isPublishing, isPart])
  const check = useBoardCheck(
    root,
    resources.filter((item) => item.access === 'read').map((item) => item.path),
    isBoard,
  )

  // Assembly setup opens a bound draft. Tab changes restore its session without sending a run.
  useEffect(() => {
    if (!properties || !isActive || properties.custom) return
    const assembly = properties.assembly
    const current = () => {
      const ref = useWorkspaceStore.getState().activeWorkspaceRef
      return (
        useTabStore.getState().activeTabId === tab.id && ref.kind === 'local' && ref.path === root
      )
    }
    if (isPart && root && current()) {
      useUIStore.getState().showPanel('product-shape')
      if (!tab.pinned) useTabStore.getState().setTabPinned(tab.id, true)
    } else if (current() && useUIStore.getState().activePanel === 'product-shape') {
      const entry = workModeForMode(properties.mode)
      if (entry) useUIStore.getState().showPanel(entry.panel)
    }
    let disposed = false
    if (assembly) useUIStore.getState().setAgentPanelMode('hidden', 'user')
    void showWorkTaskConversation(path, properties.title, {
      create: !!assembly && status !== 'done' && status !== 'dropped',
      current: () => !disposed && current(),
      draft:
        assembly && status === 'draft' ? document?.goal.split('\n已按装配位置提取')[0] : undefined,
    }).catch((e) => {
      if (!disposed && assembly && current()) toast('会话绑定失败：' + String(e), 'error')
    })
    return () => {
      disposed = true
    }
    // Only when the task (not every refresh) changes.
  }, [path, properties?.id, isActive])

  useEffect(() => {
    if (!resource && isBoard) setResource(BOARD_TAB)
    else if (!resource && isPart) setResource(PART_TAB)
    else if (!resource && isVideo) setResource(VIDEO_TAB)
    else if (!resource && resources.length > 0) setResource(resources[0].path)
  }, [resource, resources, isBoard, isPart, isVideo])

  const loadDiffs = useCallback(async () => {
    if (!root || writable.length === 0) return setDiffs([])
    const snapshotGit = await window.cclinkStudio.git.getSnapshot(root).catch(() => null)
    if (!snapshotGit || snapshotGit.availability !== 'available' || !snapshotGit.repositoryRoot) {
      return setDiffs(
        writable.map((item) => ({
          path: item.path,
          content: '',
          note: '项目没有可用的 Git，无法显示改动',
        })),
      )
    }
    const repoRoot = snapshotGit.repositoryRoot.replace(/\/+$/, '')
    const next: ResourceDiff[] = []
    for (const item of writable) {
      const absolute = `${root.replace(/\/+$/, '')}/${item.path}`
      const repoPath = absolute.startsWith(repoRoot + '/')
        ? absolute.slice(repoRoot.length + 1)
        : item.path
      const change = snapshotGit.changes.find((entry) => entry.path === repoPath)
      if (!change) {
        next.push({ path: item.path, content: '', note: '没有未提交的改动' })
        continue
      }
      const area = change.untracked ? 'untracked' : change.unstagedStatus ? 'unstaged' : 'staged'
      const diff = await window.cclinkStudio.git
        .getDiff({ workspacePath: root, path: repoPath, area })
        .catch((error: unknown) => ({
          content: '',
          error: String(error),
          binary: false,
          truncated: false,
        }))
      next.push({
        path: item.path,
        content: diff.content,
        note:
          diff.error ?? (diff.binary ? '二进制文件' : diff.truncated ? '改动较长，已截断' : null),
      })
    }
    setDiffs(next)
  }, [root, writable.map((item) => item.path).join('\n')])

  useEffect(() => {
    if (status === 'waiting' || status === 'running') void loadDiffs()
    else setDiffs(null)
  }, [status, loadDiffs, snapshot?.hash])

  const act = async (name: string, operation: () => Promise<void>): Promise<void> => {
    setBusy(name)
    try {
      await operation()
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
      void load()
    }
  }

  const start = (): Promise<void> =>
    act('start', () => startWorkTaskRun(path, properties!.title, '请开始这件工作。'))
  const complete = (note?: string): Promise<void> =>
    act('complete', async () => {
      const result = await window.cclinkStudio.workTask.complete({
        path,
        ...(note ? { note } : {}),
      })
      if (!result.success) throw new Error(result.error)
      toast(
        result.data.commit
          ? `已完成并提交 ${result.data.commit.slice(0, 7)}`
          : '已确认工作成果，未取得 Git 提交编号，请查看记录',
        result.data.commit ? 'success' : 'info',
      )
    })
  const drop = (): Promise<void> =>
    act('drop', async () => {
      if (
        !window.confirm(
          isPublishing
            ? '放弃这件工作？正在进行的发布会被停下；平台上已保存的草稿会保留，需要时到平台草稿箱删除。'
            : '放弃这件工作？正在运行的 Agent 会被停下；文件保留当前内容，状态变为「已放弃」，Agent 不能再修改。',
        )
      )
        return
      // 文章发布：先停下发布任务的执行，状态仍由发布任务自己记录。
      const execution = publishing.affair?.articlePublishing?.execution
      if (
        isPublishing &&
        publishing.affair &&
        execution?.currentAttemptId &&
        execution.currentLaunchOperationId &&
        ['preparing', 'running', 'checking-runtime', 'waiting-human'].includes(execution.status)
      ) {
        const stopped = await window.cclinkStudio.articlePublishing.terminateRuntime({
          workspaceRef,
          affairId: publishing.affair.id,
          attemptId: execution.currentAttemptId,
          executionGeneration: execution.currentGeneration,
          launchOperationId: execution.currentLaunchOperationId,
        })
        if (!stopped.success) throw new Error(`发布没有停下：${stopped.error.message}`)
      }
      const result = await window.cclinkStudio.workTask.transition({
        path,
        to: 'dropped',
        reason: '你放弃',
      })
      if (!result.success) throw new Error(result.error)
    })
  const reviseAgain = (): Promise<void> =>
    act('revise', async () => {
      await showWorkTaskConversation(path, properties!.title, { create: true })
      toast('在右侧会话里告诉 Agent 还要怎么改，发送后任务会回到「进行中」', 'info')
    })
  const saveGoal = (): Promise<void> =>
    act('goal', async () => {
      if (!snapshot || goalDraft === null) return
      const result = await window.cclinkStudio.workTask.updateGoal({
        path,
        expectedHash: goalDraft.hash,
        goal: goalDraft.text,
      })
      if (!result.success) throw new Error(result.error)
      setGoalDraft(null)
    })

  const startDrag = (event: React.PointerEvent): void => {
    event.preventDefault()
    const box = containerRef.current?.getBoundingClientRect()
    if (!box) return
    const move = (e: PointerEvent): void => {
      const ratio = Math.min(0.85, Math.max(0.15, (e.clientY - box.top) / box.height))
      setSplit(ratio)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setSplit((value) => {
        try {
          localStorage.setItem(SPLIT_KEY, String(value))
        } catch {
          // Remembering the divider is only a convenience.
        }
        return value
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const openAsText = (): void =>
    useTabStore.getState().openTab({
      type: 'editor',
      title: path.split('/').pop() ?? path,
      icon: '📄',
      filePath: path,
      forceNew: true,
    })

  if (loadError)
    return (
      <div className="work-task-view">
        <div className="work-task-broken" role="alert">
          <h2>无法读取这件工作</h2>
          <p>{loadError}</p>
        </div>
      </div>
    )
  if (!snapshot) return <div className="work-task-view work-task-loading">正在读取…</div>

  if (!document || !properties)
    return (
      <div className="work-task-view">
        <div className="work-task-broken" role="alert">
          <h2>任务文件格式有误，只读显示</h2>
          <p>
            {snapshot.error?.line ? `第 ${snapshot.error.line} 行：` : ''}
            {snapshot.error?.message}
          </p>
          <p className="muted">
            Studio 不会改动这个文件。请以文本打开并修正，保存后这里会自动刷新。
          </p>
          <button type="button" onClick={openAsText}>
            以文本打开
          </button>
          <pre className="work-task-raw" aria-label="任务文件原文">
            {raw.split('\n').map((line, index) => (
              <div
                key={index}
                className={snapshot.error?.line === index + 1 ? 'work-task-raw-error' : undefined}
              >
                <span className="work-task-raw-line">{index + 1}</span>
                {line}
              </div>
            ))}
          </pre>
        </div>
      </div>
    )

  if (properties.custom)
    return <CustomWorkbench key={properties.id} tab={tab} snapshot={snapshot} />
  const activeResource = resources.find((item) => item.path === resource) ?? null
  const resourcePath =
    activeResource && root ? `${root.replace(/\/+$/, '')}/${activeResource.path}` : null
  const finished = status === 'done' || status === 'dropped'

  const actionButtons = (step: string): React.ReactNode => {
    if (step === 'define' && status === 'draft')
      return (
        <button
          type="button"
          className="primary"
          disabled={busy !== null}
          onClick={() => void start()}
        >
          {busy === 'start' ? '正在开始…' : '开始'}
        </button>
      )
    if (step === 'agent' && status === 'running')
      return (
        <button
          type="button"
          onClick={() => void showWorkTaskConversation(path, properties.title, { create: true })}
        >
          看 Agent 会话
        </button>
      )
    if (step === 'confirm' && status === 'waiting')
      return (
        <>
          <button
            type="button"
            className="primary"
            disabled={
              busy !== null || !accepted || (isPart && !partVerified) || (isVideo && !videoRendered)
            }
            title={
              !accepted
                ? '请先采纳并保存零件版本'
                : isPart && !partVerified
                  ? '新外形还没有通过核验'
                  : isVideo && !videoRendered
                    ? '新成片还没有渲染完成'
                    : undefined
            }
            onClick={() => void complete()}
          >
            {busy === 'complete' ? '正在提交…' : '确认并提交'}
          </button>
          {isVideo && !videoRendered && videoRenderStuck && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void complete('只提交分镜，没有新成片')}
            >
              只提交分镜
            </button>
          )}
          <button type="button" disabled={busy !== null} onClick={() => void reviseAgain()}>
            再改改
          </button>
        </>
      )
    return null
  }

  return (
    <div className="work-task-view" ref={containerRef}>
      <header className="work-task-header">
        <StatusDot status={status} />
        <h2 title={snapshot.relativePath}>{properties.title}</h2>
        <span className="work-task-chip">
          {properties.assembly ? '结构设计' : WORK_TASK_MODE_LABEL[properties.mode]}
        </span>
        <span className={`work-task-chip work-task-status-${status}`} role="status">
          {isPart ? 'AI 工作 · ' : ''}
          {properties.assembly && status === 'draft'
            ? '待发送'
            : status
              ? WORK_TASK_STATUS_LABEL[status]
              : ''}
        </span>
        {isPart && lastFit(document.records) ? (
          <span className="work-task-header-path">有试装件 · 查看试配记录</span>
        ) : (
          <span className="work-task-header-path">{snapshot.relativePath}</span>
        )}
        {!finished && (
          <button
            type="button"
            className="work-task-ghost"
            disabled={busy !== null}
            onClick={() => void drop()}
          >
            放弃
          </button>
        )}
      </header>

      {isPublishing && (
        <>
          <section className="work-task-top publishing" aria-label="投稿网页">
            <PublishingTop
              ownerTabId={tab.id}
              affair={publishing.affair}
              error={publishing.error}
            />
          </section>
          <PublishingStrip
            affair={publishing.affair}
            workspaceRef={workspaceRef}
            taskStatus={status}
            busy={busy !== null}
            onFinishDraft={() => void complete('只保存草稿，未公开发布')}
          />
        </>
      )}
      <section
        className="work-task-top"
        hidden={isPublishing}
        style={{ flexBasis: bottomCollapsed ? 'calc(100% - 36px)' : `${split * 100}%` }}
        aria-label="资源"
      >
        <div className="work-task-subtabs" role="tablist" aria-label="资源">
          {isBoard && (
            <button
              type="button"
              role="tab"
              aria-selected={resource === BOARD_TAB}
              className={resource === BOARD_TAB ? 'active' : ''}
              onClick={() => setResource(BOARD_TAB)}
            >
              板子
            </button>
          )}
          {isVideo && (
            <button
              type="button"
              role="tab"
              aria-selected={resource === VIDEO_TAB}
              className={resource === VIDEO_TAB ? 'active' : ''}
              onClick={() => setResource(VIDEO_TAB)}
            >
              ▶ 预览
            </button>
          )}
          {isPart && (
            <button
              type="button"
              role="tab"
              aria-selected={resource === PART_TAB}
              className={resource === PART_TAB ? 'active' : ''}
              onClick={() => setResource(PART_TAB)}
            >
              3D
            </button>
          )}
          {resources
            .filter(
              (item) =>
                !properties.assembly &&
                !(isPart && item.access === 'write' && item.path.startsWith('产品设计/')),
            )
            .map((item) => (
              <button
                type="button"
                role="tab"
                key={item.path}
                aria-selected={item.path === resource}
                className={item.path === resource ? 'active' : ''}
                onClick={() => setResource(item.path)}
                title={item.path}
              >
                {item.path.split('/').pop()}
                <small>{item.access === 'write' ? '可写' : '只读'}</small>
              </button>
            ))}
        </div>
        <div className="work-task-top-body">
          {resource === BOARD_TAB ? (
            <BoardTop check={check} />
          ) : resource === VIDEO_TAB ? (
            <AiVideoTop state={video} />
          ) : resource === PART_TAB ? (
            <PartEditTop
              root={root!}
              assembly={properties.assembly}
              partDir={root + '/' + writable[0]?.path}
              key={properties.id}
              state={part}
              taskPath={path}
              title={properties.title}
              hash={snapshot.hash}
              records={document.records}
              status={properties.status}
            />
          ) : !activeResource || !resourcePath ? (
            <p className="work-task-empty">这件工作还没有资源。在「详情」里添加。</p>
          ) : isMarkdownDocumentPath(resourcePath) ? (
            <MarkdownEditor
              key={resourcePath}
              filePath={resourcePath}
              tabId={`work-task:${tab.id}:${activeResource.path}`}
              embedded
            />
          ) : (
            <div className="work-task-empty">
              <p>{activeResource.path}</p>
              <button
                type="button"
                onClick={() =>
                  useTabStore.getState().openTab({
                    type: /\.ste?p$/i.test(activeResource.path) ? 'model' : 'file-preview',
                    title: activeResource.path.split('/').pop() ?? activeResource.path,
                    icon: '📄',
                    filePath: resourcePath,
                  })
                }
              >
                在新标签中打开
              </button>
            </div>
          )}
        </div>
      </section>

      <div
        className="work-task-divider"
        role="separator"
        aria-orientation="horizontal"
        aria-label="拖动调整上下高度"
        onPointerDown={startDrag}
        onDoubleClick={() => setBottomCollapsed((value) => !value)}
      />

      <section className="work-task-bottom" aria-label="进度与信息">
        <div className="work-task-subtabs" role="tablist" aria-label="进度与信息">
          {(
            [
              ...(isPublishing ? [] : [['progress', '进度']]),
              ['details', '详情'],
              ['records', `记录 ${document.records.length}`],
              ['source', '原文'],
            ] as Array<[BottomTab, string]>
          ).map(([value, label]) => (
            <button
              type="button"
              role="tab"
              key={value}
              aria-selected={bottom === value && !bottomCollapsed}
              className={bottom === value && !bottomCollapsed ? 'active' : ''}
              onClick={() => {
                setBottom(value)
                setBottomCollapsed(false)
              }}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="work-task-collapse"
            aria-label={bottomCollapsed ? '展开下半部分' : '收起下半部分'}
            onClick={() => setBottomCollapsed((value) => !value)}
          >
            {bottomCollapsed ? '▴' : '▾'}
          </button>
        </div>
        {!bottomCollapsed && (
          <div className="work-task-bottom-body">
            {bottom === 'progress' && (
              <div className="work-task-progress">
                {status === 'dropped' && <p className="work-task-note">这件工作已放弃。</p>}
                {isPart && (
                  <PartEditSteps
                    steps={partSteps}
                    actions={(key) =>
                      actionButtons(
                        key === 'start'
                          ? 'define'
                          : key === 'generate'
                            ? 'agent'
                            : key === 'confirm'
                              ? 'confirm'
                              : key,
                      )
                    }
                  />
                )}
                {isVideo && (
                  <div className="ai-video-progress">
                    <PartEditSteps
                      label="AI 视频步骤"
                      steps={videoSteps}
                      actions={(key) =>
                        key === 'edit' ? (
                          actionButtons(status === 'draft' ? 'define' : 'agent')
                        ) : key === 'render' ? (
                          status === 'waiting' &&
                          videoSteps.find((step) => step.key === 'render')?.state !== 'active' ? (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void autoRender.start()}
                            >
                              重新渲染
                            </button>
                          ) : null
                        ) : key === 'confirm' ? (
                          actionButtons('confirm')
                        ) : null
                      }
                    />
                    <AiVideoChanges state={video} />
                  </div>
                )}
                <ol className="work-task-steps" hidden={isPart || isVideo}>
                  {STEPS.map((step) => {
                    const done = status ? step.doneAt.includes(status) : false
                    const active = status ? step.activeAt.includes(status) : false
                    return (
                      <li
                        key={step.key}
                        className={done ? 'done' : active ? 'active' : ''}
                        aria-current={active ? 'step' : undefined}
                      >
                        <span className="work-task-step-mark">
                          {done ? '✓' : active ? '●' : '○'}
                        </span>
                        <span className="work-task-step-label">
                          {step.label}
                          {active && step.key === 'agent' && (
                            <small>Agent 正在处理，完成后会转为「等你确认」</small>
                          )}
                          {active && step.key === 'confirm' && (
                            <small>看下面的改动，没问题就确认并提交</small>
                          )}
                        </span>
                        <span className="work-task-step-actions">{actionButtons(step.key)}</span>
                      </li>
                    )
                  })}
                  <li className={commitStep.state === 'pending' ? '' : commitStep.state}>
                    <span className="work-task-step-mark">
                      {commitStep.state === 'done'
                        ? '✓'
                        : commitStep.state === 'failed'
                          ? '✕'
                          : '○'}
                    </span>
                    <span className="work-task-step-label">
                      {commitStep.label}
                      {commitStep.evidence && <small>{commitStep.evidence}</small>}
                    </span>
                  </li>
                </ol>
                {isBoard && <BoardCheckResults check={check} />}
                {diffs && diffs.length > 0 && !isPart && !isVideo && (
                  <div className="work-task-diffs" aria-label="可写资源的改动">
                    <h3>可写资源的改动（与上次提交相比）</h3>
                    {diffs.map((diff) => (
                      <details key={diff.path} open={Boolean(diff.content)}>
                        <summary>
                          {diff.path}
                          {diff.note && <small> · {diff.note}</small>}
                        </summary>
                        {diff.content && (
                          <pre className="work-task-diff">
                            {diffBody(diff.content).map((line, index) => (
                              <div
                                key={index}
                                className={
                                  line.startsWith('+') && !line.startsWith('+++')
                                    ? 'add'
                                    : line.startsWith('-') && !line.startsWith('---')
                                      ? 'del'
                                      : undefined
                                }
                              >
                                {line}
                              </div>
                            ))}
                          </pre>
                        )}
                      </details>
                    ))}
                  </div>
                )}
              </div>
            )}
            {bottom === 'details' && (
              <dl className="work-task-details">
                <dt>要做什么</dt>
                <dd>
                  {goalDraft === null ? (
                    <>
                      <p className="work-task-goal">{document.goal || '（未填写）'}</p>
                      {!finished && (
                        <button
                          type="button"
                          className="work-task-link"
                          onClick={() => setGoalDraft({ text: document.goal, hash: snapshot.hash })}
                        >
                          修改
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <textarea
                        value={goalDraft.text}
                        rows={4}
                        onChange={(e) => setGoalDraft({ ...goalDraft, text: e.target.value })}
                      />
                      {snapshot.hash !== goalDraft.hash && (
                        <p role="alert">原文件已更改。请保留草稿内容，取消后重新核对。</p>
                      )}
                      <button
                        type="button"
                        disabled={busy !== null || snapshot.hash !== goalDraft.hash}
                        onClick={() => void saveGoal()}
                      >
                        保存
                      </button>
                      <button type="button" onClick={() => setGoalDraft(null)}>
                        取消
                      </button>
                    </>
                  )}
                </dd>
                <dt>资源</dt>
                <dd>
                  <ul>
                    {resources.map((item) => (
                      <li key={item.path}>
                        {item.path} <small>{item.access === 'write' ? '可写' : '只读'}</small>
                      </li>
                    ))}
                    {resources.length === 0 && <li>无</li>}
                  </ul>
                </dd>
                <dt>要求</dt>
                <dd>
                  {properties.requirements.length === 0
                    ? '无'
                    : properties.requirements
                        .map((r) =>
                          [r.done_when, r.lock && `不能改：${r.lock}`, r.note]
                            .filter(Boolean)
                            .join('；'),
                        )
                        .join('\n')}
                </dd>
                <dt>完成后</dt>
                <dd>{properties.on_finish === 'auto-commit' ? '自动提交' : '你确认后提交 Git'}</dd>
                <dt>创建时间</dt>
                <dd>{properties.created}</dd>
                {properties.finished && (
                  <>
                    <dt>结束时间</dt>
                    <dd>{properties.finished}</dd>
                  </>
                )}
                <dt>文件</dt>
                <dd>{snapshot.relativePath}</dd>
              </dl>
            )}
            {bottom === 'records' && (
              <ol className="work-task-records">
                {document.records.map((record, index) => (
                  <li key={index}>{record.text.split(benchTag, 1)[0]}</li>
                ))}
                {document.records.length === 0 && <li className="muted">还没有记录</li>}
              </ol>
            )}
            {bottom === 'source' && (
              <div className="work-task-source">
                <button type="button" onClick={openAsText}>
                  以文本打开
                </button>
                <pre className="work-task-raw">{raw}</pre>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
