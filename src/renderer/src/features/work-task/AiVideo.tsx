import { gitStep } from './git-step'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MediaProject, MediaProjectScene } from '@shared/media-production/media-project-types'
import type {
  MediaRenderRuntimeStatus,
  MediaRenderTask,
} from '@shared/media-production/media-render-types'
import type { WorkTaskGitResult } from '@shared/ipc/work-task'
import type { WorkTaskStatus } from '@shared/work-task/work-task-file'
import { ExternalToolCard } from '../../components/external-tools/ExternalToolCard'

/**
 * AI 视频短工作（W5b, ADR 0035）. Facts come from their owners: the storyboard from the video
 * project (MediaProjectService), renders from MediaRenderService's task ledger, 改前 from the copy
 * Studio kept before the first run. This view holds no project or render state of its own.
 */

export interface AiVideoState {
  project: MediaProject | null
  directory: string | null
  /** The storyboard before this task's first run, or null before it started. */
  before: MediaProject | null
  renders: MediaRenderTask[]
  runtime: MediaRenderRuntimeStatus | null
  error: string | null
}

export interface SceneChange {
  sceneId: string
  index: number
  title: string
  parts: string[]
}

const EMPTY: AiVideoState = {
  project: null,
  directory: null,
  before: null,
  renders: [],
  runtime: null,
  error: null,
}

function sceneTitle(scene: MediaProjectScene, index: number): string {
  const text = (scene.subtitle || scene.visualDescription || scene.narration).trim()
  return text ? text.slice(0, 14) : `镜头 ${index + 1}`
}

/** What changed per scene between 改前 and now (by scene id). */
export function sceneChanges(before: MediaProject | null, now: MediaProject | null): SceneChange[] {
  if (!before || !now) return []
  const old = new Map(before.scenes.map((scene) => [scene.id, scene]))
  const changes: SceneChange[] = []
  now.scenes.forEach((scene, index) => {
    const previous = old.get(scene.id)
    const parts: string[] = []
    if (!previous) parts.push('新镜头')
    else {
      if (previous.durationSeconds !== scene.durationSeconds)
        parts.push(`时长 ${previous.durationSeconds} → ${scene.durationSeconds} 秒`)
      if (previous.subtitle !== scene.subtitle)
        parts.push(`字幕「${previous.subtitle}」→「${scene.subtitle}」`)
      if (previous.narration !== scene.narration) parts.push('口播已改')
      if (previous.visualDescription !== scene.visualDescription) parts.push('画面说明已改')
      if ((previous.assetId ?? null) !== (scene.assetId ?? null)) parts.push('换了素材')
    }
    if (parts.length)
      changes.push({ sceneId: scene.id, index, title: sceneTitle(scene, index), parts })
  })
  return changes
}

/** The newest render of the project's current revision, if any. */
export function currentRender(state: AiVideoState): MediaRenderTask | null {
  const revision = state.project?.revision
  return (
    state.renders
      .filter((task) => task.projectRevision === revision)
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  )
}

/** The newest finished render of any revision (shown as 上一版 while a new one renders). */
export function latestFinishedRender(state: AiVideoState): MediaRenderTask | null {
  return (
    state.renders
      .filter((task) => task.status === 'succeeded')
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  )
}

function parseProject(text: string | null | undefined): MediaProject | null {
  if (!text) return null
  try {
    return JSON.parse(text) as MediaProject
  } catch {
    return null
  }
}

export function outputPathFor(directory: string, project: MediaProject): string {
  const name = project.title.replace(/[\\/:*?"<>|]/g, ' ').trim() || '成片'
  return `${directory.replace(/\/+$/, '')}/成片/${name}.mp4`
}

/** Loads the project, its renders and 改前; polls while a render runs. */
export function useAiVideo(
  taskPath: string,
  root: string | null,
  projectPath: string | null,
  refreshKey: string,
  active: boolean,
): AiVideoState & { reload: () => void } {
  const [state, setState] = useState<AiVideoState>(EMPTY)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((value) => value + 1), [])

  useEffect(() => {
    if (!active || !root || !projectPath) return
    let cancelled = false
    void (async () => {
      try {
        const dir = `${root.replace(/\/+$/, '')}/${projectPath}`
        const file = await window.cclinkStudio.fs.readFile(`${dir}/video-project.json`)
        const id = (JSON.parse(file.content) as { id?: string }).id
        if (!id) throw new Error('video-project.json 里没有工程 ID')
        const [got, renders, runtime, baseline] = await Promise.all([
          window.cclinkStudio.mediaProjects.get(root, id),
          window.cclinkStudio.mediaRender.listTasks(root, id),
          window.cclinkStudio.mediaRender.getRuntimeStatus(),
          window.cclinkStudio.workTask.partBaseline({ path: taskPath }),
        ])
        if (!got.success) throw new Error(got.error.message)
        if (cancelled) return
        setState({
          project: got.project,
          directory: got.location?.directory ?? dir,
          before:
            baseline.success && baseline.data ? parseProject(baseline.data.videoProjectJson) : null,
          renders: renders.success ? renders.tasks : [],
          runtime: runtime.success ? runtime.runtime : null,
          error: null,
        })
      } catch (error) {
        if (!cancelled)
          setState((current) => ({
            ...current,
            error: error instanceof Error ? error.message : String(error),
          }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active, root, projectPath, taskPath, refreshKey, tick])

  // A render in progress: follow its real progress from the render service.
  const rendering = state.renders.some(
    (task) => task.status === 'queued' || task.status === 'running',
  )
  useEffect(() => {
    if (!rendering) return
    const timer = window.setInterval(reload, 1000)
    return () => window.clearInterval(timer)
  }, [rendering, reload])

  return { ...state, reload }
}

/** The storyboard changed in this task: the project revision moved past 改前. */
export function storyboardEdited(state: AiVideoState): boolean {
  return Boolean(state.project && state.before && state.project.revision !== state.before.revision)
}

/**
 * Starts the render once per revision when the Agent finished (task 等你确认) and FFmpeg is
 * available. Rendering is local and free; the render service owns the task.
 */
export function useAutoRender(
  state: AiVideoState & { reload: () => void },
  root: string | null,
  status: WorkTaskStatus | null,
): { start: () => Promise<void>; error: string | null } {
  const started = useRef(new Set<number>())
  const [error, setError] = useState<string | null>(null)
  const start = useCallback(async () => {
    const { project, directory } = state
    if (!project || !directory || !root) return
    started.current.add(project.revision)
    setError(null)
    const result = await window.cclinkStudio.mediaRender.createTask({
      workspacePath: root,
      projectId: project.id,
      projectRevision: project.revision,
      outputPath: outputPathFor(directory, project),
    })
    if (!result.success) {
      // The next click checks again (FFmpeg may have been installed meanwhile).
      started.current.delete(project.revision)
      setError(result.error.message)
    }
    state.reload()
  }, [state, root])
  const revision = state.project?.revision
  const shouldStart =
    status === 'waiting' &&
    storyboardEdited(state) &&
    state.runtime?.available === true &&
    !currentRender(state) &&
    revision !== undefined &&
    !started.current.has(revision)
  useEffect(() => {
    if (shouldStart) void start()
  }, [shouldStart, start])
  return { start, error }
}

function formatSeconds(value: number): string {
  const seconds = Math.max(0, Math.round(value))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function AiVideoTop({
  state,
}: {
  /** `reload` re-reads FFmpeg too, so a just-installed FFmpeg lets the render start. */
  state: AiVideoState & { reload?: () => void }
}): React.ReactElement {
  const project = state.project
  const render = currentRender(state)
  const finished = render?.status === 'succeeded' ? render : null
  const shown = finished ?? latestFinishedRender(state)
  const [video, setVideo] = useState<{ path: string; url: string } | null>(null)
  const [videoError, setVideoError] = useState<string | null>(null)

  useEffect(() => {
    if (!shown || video?.path === shown.outputPath + shown.updatedAt) return
    let cancelled = false
    void window.cclinkStudio.fs
      .renderFile(shown.outputPath)
      .then((result) => {
        if (cancelled) return
        if (result.kind === 'media' && result.playable && result.content && result.mimeType)
          setVideo({
            path: shown.outputPath + shown.updatedAt,
            url: `data:${result.mimeType};base64,${result.content}`,
          })
        else setVideoError('成片无法内嵌播放')
      })
      .catch(() => !cancelled && setVideoError('读取成片失败'))
    return () => {
      cancelled = true
    }
  }, [shown, video?.path])

  if (state.error) return <p className="work-task-empty">读取视频工程失败：{state.error}</p>
  if (!project) return <p className="work-task-empty">正在读取视频工程…</p>
  const changed = new Set(sceneChanges(state.before, project).map((item) => item.sceneId))
  const total = project.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0)
  const stale = Boolean(shown && shown !== finished)
  return (
    <div className="ai-video-top">
      <div className="part-edit-bar" role="toolbar" aria-label="视频">
        <strong>{finished ? '新成片' : shown ? '上一版成片' : '分镜'}</strong>
        <span className="work-task-chip">{formatSeconds(total)}</span>
        {changed.size > 0 && <small>本轮改过 {changed.size} 个镜头</small>}
      </div>
      <div className="ai-video-screen">
        {video && shown ? (
          <video
            key={video.path}
            src={video.url}
            controls
            autoPlay={Boolean(finished)}
            muted
            aria-label={finished ? '新成片' : '上一版成片'}
          />
        ) : !videoError && state.runtime && !state.runtime.available ? (
          <div className="work-task-empty">
            <p>这台电脑没有可用的 FFmpeg，暂时不能渲染成片；分镜改动已保存。</p>
            {/* Same card as 设置 > 组件管理; once FFmpeg is found the render can start. */}
            <ExternalToolCard toolId="ffmpeg" onReady={() => state.reload?.()} />
          </div>
        ) : (
          <p className="work-task-empty">
            {videoError ?? '还没有成片；分镜改好后 Studio 会渲染。'}
          </p>
        )}
        {stale && render?.status !== 'failed' && (render || storyboardEdited(state)) && (
          <div className="ai-video-stale">
            {render ? '新成片渲染中，完成后自动替换并播放' : '分镜已改，等待渲染'}
          </div>
        )}
      </div>
      <div className="ai-video-timeline" aria-label="场景时间线">
        {project.scenes.map((scene, index) => (
          <div
            key={scene.id}
            className={`ai-video-scene ${changed.has(scene.id) ? 'changed' : ''}`}
            style={{ flexGrow: scene.durationSeconds }}
            title={scene.subtitle}
          >
            {sceneTitle(scene, index)}
            <small>
              {scene.durationSeconds} 秒{changed.has(scene.id) ? ' · 本轮改过' : ''}
            </small>
          </div>
        ))}
      </div>
    </div>
  )
}

export interface VideoStep {
  key: 'edit' | 'render' | 'confirm' | 'commit'
  label: string
  state: 'done' | 'active' | 'failed' | 'pending'
  evidence?: string
  progress?: number
}

const RENDER_STEP_LABEL: Record<MediaRenderTask['step'], string> = {
  validating: '检查素材',
  preparing: '准备',
  'rendering-scenes': '合成镜头',
  concatenating: '拼接',
  compositing: '叠加字幕和配乐',
  exporting: '导出',
  completed: '完成',
}

/** 改分镜 → 渲染 MP4 → 你确认成片 → 提交到 Git, from task status, the project and its renders. */
export function aiVideoSteps(
  status: WorkTaskStatus | null,
  state: AiVideoState,
  renderError: string | null,
  git?: WorkTaskGitResult,
): VideoStep[] {
  const edited = storyboardEdited(state)
  const changes = sceneChanges(state.before, state.project)
  const render = currentRender(state)
  const missing = state.runtime && !state.runtime.available
  const rendered = render?.status === 'succeeded'
  const finished = status === 'done'
  const renderStep: VideoStep = rendered
    ? {
        key: 'render',
        label: '渲染 MP4',
        state: 'done',
        evidence: `${render!.outputPath.split('/').slice(-2).join('/')} · 用时 ${Math.round((render!.updatedAt - render!.createdAt) / 1000)} 秒`,
      }
    : render?.status === 'failed'
      ? {
          key: 'render',
          label: '渲染 MP4',
          state: 'failed',
          evidence: render.errorMessage ?? '渲染失败',
        }
      : render
        ? {
            key: 'render',
            label: '渲染 MP4',
            state: 'active',
            evidence: `FFmpeg · ${RENDER_STEP_LABEL[render.step]} · ${Math.round(render.progress)}%`,
            progress: render.progress,
          }
        : renderError
          ? { key: 'render', label: '渲染 MP4', state: 'failed', evidence: renderError }
          : missing && edited
            ? {
                key: 'render',
                label: '渲染 MP4',
                state: 'failed',
                evidence: `这台电脑没有 FFmpeg，不能渲染。分镜改动已保存，装好后点「重新渲染」（${state.runtime?.reason ?? '未检测到 FFmpeg'}）`,
              }
            : { key: 'render', label: '渲染 MP4', state: 'pending' }
  return [
    {
      key: 'edit',
      label: '改分镜',
      state: edited
        ? 'done'
        : status === 'running'
          ? 'active'
          : status === 'draft'
            ? 'active'
            : 'pending',
      evidence: edited
        ? changes.length
          ? changes.map((item) => `镜头 ${item.index + 1}：${item.parts.join('，')}`).join('；')
          : '工程已保存（镜头内容没有变化）'
        : status === 'running'
          ? 'Agent 正在改分镜'
          : status === 'waiting'
            ? 'Agent 这一轮没有改分镜'
            : '写好要做什么后点「开始」',
    },
    renderStep,
    {
      key: 'confirm',
      label: '你确认成片',
      state: finished ? 'done' : status === 'waiting' ? 'active' : 'pending',
      evidence:
        status === 'waiting'
          ? rendered
            ? '看上面的新成片，没问题就确认并提交'
            : missing
              ? '可以只提交分镜，成片以后再渲染'
              : undefined
          : undefined,
    },
    status === 'done'
      ? gitStep(status, git)
      : { ...gitStep(status), evidence: '工程文件夹（分镜、素材、成片）+ 任务文件' },
  ]
}

export function AiVideoChanges({ state }: { state: AiVideoState }): React.ReactElement | null {
  const changes = sceneChanges(state.before, state.project)
  if (!state.project) return null
  return (
    <div className="ai-video-changes" aria-label="这一轮改了什么">
      <h3>这一轮改了什么</h3>
      {changes.length === 0 ? (
        <p className="muted">还没有镜头改动</p>
      ) : (
        <ul>
          {changes.map((item) => (
            <li key={item.sceneId}>
              <b>
                镜头 {item.index + 1} · {item.title}
              </b>
              {item.parts.map((part) => (
                <div key={part}>{part}</div>
              ))}
            </li>
          ))}
        </ul>
      )}
      <p className="muted">本轮没有调用付费生成</p>
    </div>
  )
}
