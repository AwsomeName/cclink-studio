import { MediaWorkflowPanels } from './MediaWorkflowPanels'
import { ExternalToolCard } from '../../components/external-tools/ExternalToolCard'
import { ScreenPreview, FrameControls, Evidence } from './VideoFraming'
import type { VideoCue } from '@shared/media-production/video-creation'
import { videoAspects, checkCaptions } from '@shared/media-production/video-creation'
import { useEffect, useState, useRef } from 'react'
import type {
  MediaProject,
  MediaProjectAsset,
  MediaProjectScene,
} from '@shared/media-production/media-project-types'
import type { MediaRenderTask } from '@shared/media-production/media-render-types'
import {
  suggestRecordingCut,
  chooseMaterial,
  citeFile,
  shortPath,
  useVideoRail,
  VideoTargets,
} from './video-navigation'
import { useUIStore } from '../../stores/ui-store'
import './video-studio.css'

interface Props {
  project: MediaProject
  directory: string
  missing: string[]
  dirty: boolean
  busy: boolean
  error: string | null
  voiceover: () => Promise<void>
  mutate: (recipe: (current: MediaProject) => MediaProject) => void
  save: () => Promise<boolean>
  update: (next: Partial<MediaProject>, commit?: boolean) => void
}
const duration = (scenes: MediaProjectScene[]) =>
  Math.round(scenes.reduce((t, s) => t + s.durationSeconds, 0) * 10) / 10
const rounded = (seconds: number) => Math.round(seconds * 10) / 10
const clipDefault = { start: 0, focus: 0.5, locked: false }

function usePreview(workspacePath: string, projectId: string, asset?: MediaProjectAsset) {
  const [result, setResult] = useState<{ path: string; url?: string; error?: string }>()
  const path = asset?.path,
    assetId = asset?.id,
    kind = asset?.kind
  useEffect(() => {
    if (!path) return
    let obsolete = false
    if (kind === 'video' && assetId) {
      let id: string | undefined
      const release = () => {
        if (id)
          void window.cclinkStudio.mediaProjects.preview({ action: 'close', id }).catch(() => {})
      }
      void window.cclinkStudio.mediaProjects
        .preview({ action: 'open', workspacePath, projectId, assetId })
        .then((stream) => {
          id = stream?.id
          if (obsolete) return release()
          setResult(
            stream ? { path, url: stream.url } : { path, error: '无法打开视频，请重新关联素材' },
          )
        })
        .catch(() => {
          if (!obsolete) setResult({ path, error: '无法读取视频' })
        })
      return () => {
        obsolete = true
        release()
      }
    }
    void window.cclinkStudio.fs
      .renderFile(path)
      .then((file) => {
        if (obsolete) return
        if ((file.kind === 'media' || file.kind === 'image') && file.content && file.mimeType)
          setResult({ path, url: 'data:' + file.mimeType + ';base64,' + file.content })
        else setResult({ path, error: file.kind === 'media' ? file.reason : '无法内嵌预览此素材' })
      })
      .catch(() => {
        if (!obsolete) setResult({ path, error: '文件不可读取，请重新关联素材' })
      })
    return () => {
      obsolete = true
    }
  }, [path, workspacePath, projectId, kind, assetId])
  return result?.path === path ? result : undefined
}

export function VideoEditor({
  project: p,
  directory,
  missing,
  dirty,
  busy,
  error,
  save,
  mutate,
  voiceover,
  update,
}: Props) {
  const root = p.workspaceRef.path
  const { rail, projects } = useVideoRail(root)
  const options = p.video!
  const [message, info] = useState('')
  const [pending, setPending] = useState(false)
  const [tasks, setTasks] = useState<MediaRenderTask[]>([])
  const [playhead, seek] = useState(0)
  const [playing, play] = useState(false)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [safe, setSafe] = useState(false)
  const [showDirectory, setShowDirectory] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const disabled = busy || pending
  const assets = p.assets ?? []
  const history = p.versions ?? []
  const index = Math.min(previewIndex ?? options.selectedScene, p.scenes.length - 1)
  const scene = p.scenes[index]
  const clip = scene.clip ?? clipDefault
  const asset = assets.find((a) => a.id === scene.assetId)
  const offline = asset && missing.includes(asset.id)
  const view = usePreview(root, p.id, offline ? undefined : asset)
  const voice = assets.find(
    (a) => a.kind === 'audio' && a.id === p.renderSettings?.narrationAssetId,
  )
  const speech = usePreview(root, p.id, voice)
  const cues: VideoCue[] = scene.clip?.cues ?? []
  const review = (s: MediaProjectScene) => {
    const start = s.clip?.start ?? 0
    return (options.reviewTimes ?? []).filter(
      (t) =>
        t >= start &&
        t < start + s.durationSeconds &&
        s.assetId === assets.find((a) => a.path === p.source.path)?.id,
    )
  }
  const caption = cues.filter((c) => c.at <= playhead).at(-1)?.text ?? scene.subtitle
  const jump = (at: number) => {
    play(false)
    if (video.current) video.current.currentTime = at
    seek(at)
  }
  const before = duration(p.scenes.slice(0, index))
  const ratio = p.brief.aspectRatio
  const ratios = videoAspects(options.platforms)
  const storyboard = options.stage === 'storyboard'
  const ready = p.scenes.every((s) => s.assetId) && !missing.length
  const editScene = (patch: Partial<MediaProjectScene>, commit = false) => {
    const scenes = p.scenes.map((s, i) => (i === index ? { ...s, ...patch } : s))
    update({ scenes, video: { ...options, selectedScene: index } }, commit)
  }
  const remember = () =>
    [
      ...history,
      {
        label: '版本 ' + p.revision + ' · ' + duration(p.scenes) + ' 秒',
        scenes: p.scenes,
        settings: options,
      },
    ].slice(-20)
  const replaceShots = (
    scenes: MediaProjectScene[],
    selected: number,
    restore?: typeof options,
  ) => {
    play(false)
    setPreviewIndex(null)
    update({
      versions: remember(),
      scenes: scenes.map((s, order) => ({ ...s, order })),
      video: {
        ...options,
        ...(restore
          ? {
              summary: restore.summary,
              frame: options.frame?.mask
                ? {
                    box: { left: 0, top: 0, right: 100, bottom: 100 },
                    ...restore.frame,
                    mask: options.frame.mask,
                  }
                : restore.frame,
              coverAt: restore.coverAt,
              reviewTimes: restore.reviewTimes,
              readings: restore.readings,
            }
          : {}),
        selectedScene: selected,
      },
    })
  }
  const material = async (old?: MediaProjectAsset, target?: 'logo' | 'music' | 'narration') => {
    const path = await chooseMaterial(root, old?.kind === 'video', target)
    if (!path) return
    setPending(true)
    try {
      const result = await window.cclinkStudio.mediaProjects.importAsset({
        workspacePath: root,
        projectId: p.id,
        sourcePath: path,
        storage: 'auto',
      })
      if (!result.success) throw new Error(result.error.message)
      const added = result.asset
      if (old && (added.kind !== old.kind || added.sha256 !== old.sha256))
        throw new Error('所选文件与原素材内容不同，请重新选择原文件')
      if (target) {
        if (added.kind !== (target === 'logo' ? 'image' : 'audio')) throw Error('素材类型不符')
        const existing = assets.find((a) => a.path === added.path)
        const field =
          target === 'logo'
            ? 'logoAssetId'
            : target === 'music'
              ? 'musicAssetId'
              : 'narrationAssetId'
        update(
          {
            assets: existing ? assets : [...assets, added],
            renderSettings: { ...p.renderSettings!, [field]: existing?.id ?? added.id },
            video: target === 'music' ? { ...options, ambient: false } : options,
          },
          false,
        )
        return
      }
      if (!old && assets.some((a) => a.path === added.path)) throw new Error('该素材已在工程内')
      update({
        assets: old
          ? assets.map((a) => (a.id === old.id ? { ...added, id: old.id } : a))
          : [...assets, added],
      })
      info('')
    } catch (e) {
      info(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
    }
  }
  const [runtimeError, setRuntimeError] = useState('')
  const runtime = () =>
    void window.cclinkStudio.mediaRender
      .getRuntimeStatus()
      .then((r) =>
        setRuntimeError(
          !r.success
            ? r.error.message
            : r.runtime.available
              ? ''
              : (r.runtime.reason ?? '需要 FFmpeg'),
        ),
      )
      .catch(() => setRuntimeError('无法检查 FFmpeg'))
  useEffect(runtime, [])
  const { problems: briefCues, missing: omitted } = checkCaptions(
    p.scenes,
    options.readings ?? [],
    assets.find((a) => a.path === p.source.path)?.id,
    p.brief.brand.callToAction,
  )
  const warnings = [
    briefCues.length ? '字幕停留过短，原片 ' + briefCues.map((c) => c.at + ' 秒').join('、') : '',
    omitted.length ? '缺少关键数字 ' + omitted.map((r) => r.label + ' ' + r.value).join('、') : '',
  ]
    .filter(Boolean)
    .join('。')
  const renderActive = tasks.some((t) => t.status === 'running' || t.status === 'queued')
  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const result = await window.cclinkStudio.mediaRender.listTasks(root, p.id)
        if (active && result.success) setTasks(result.tasks)
      } catch {
        if (active) info('无法读取成片任务，请重新打开工程')
      }
    }
    void load()
    const interval = renderActive ? setInterval(() => void load(), 1200) : undefined
    return () => {
      active = false
      clearInterval(interval)
    }
  }, [root, p.id, renderActive])
  const retry = async (task: MediaRenderTask) => {
    if (!window.confirm('用当前已保存的工程重新导出到 ' + task.outputPath + '？')) return
    setPending(true)
    try {
      const result = await window.cclinkStudio.mediaRender.retryTask(root, task.id)
      if (!result.success) throw Error(result.error.message)
      setTasks((prev) => [result.task, ...prev.filter((t) => t.id !== result.task.id)])
      info('')
    } catch (e) {
      info(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
    }
  }
  const exportPackage = async () => {
    setPending(true)
    try {
      const unchecked = p.scenes
        .flatMap((s) => s.clip?.cues ?? [])
        .filter((c) => !c.checked && /\d/.test(c.text))
      if (
        (options.summary || warnings) &&
        !window.confirm(
          (warnings ? warnings + '。' : '') +
            (p.scenes.some((s) => review(s).length)
              ? '时间线上标有画面突变，请核对是否包含切屏或弹窗。'
              : '') +
            (unchecked.length ? unchecked.length + ' 条数字字幕待核对。' : '') +
            '请检查对话、弹窗与输入区有无隐私，确认导出到本地？',
        )
      )
        return
      const stamp = Date.now()
      for (const aspectRatio of ratios) {
        const path =
          directory +
          '/成片/v' +
          p.revision +
          '-' +
          aspectRatio.replace(':', 'x') +
          '-' +
          stamp +
          '.mp4'
        const result = await window.cclinkStudio.mediaRender.createTask({
          workspacePath: root,
          projectId: p.id,
          projectRevision: p.revision,
          outputPath: path,
          aspectRatio,
        })
        if (!result.success) throw new Error(aspectRatio + ' ' + result.error.message)
        setTasks((prev) => [result.task, ...prev.filter((t) => t.id !== result.task.id)])
      }
      info('')
    } catch (e) {
      info(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
    }
  }
  useEffect(() => {
    if (!playing || !video.current) return
    const v = video.current
    let id = 0
    const step = () => {
      if (!v.paused) {
        seek(v.currentTime)
        if (v.currentTime >= clip.start + scene.durationSeconds) {
          v.pause()
          next()
          return
        }
      }
      id = v.requestVideoFrameCallback(step)
    }
    id = v.requestVideoFrameCallback(step)
    return () => v.cancelVideoFrameCallback(id)
  }, [playing, index, clip.start, scene.durationSeconds, view?.url])
  const next = () => {
    if (index + 1 < p.scenes.length) setPreviewIndex(index + 1)
    else {
      play(false)
      video.current?.pause()
    }
  }
  useEffect(() => {
    seek(clip.start)
    const player = video.current
    if (player) player.currentTime = clip.start
  }, [index, clip.start, view?.url])
  useEffect(() => {
    if (!playing) {
      video.current?.pause()
      return
    }
    if (!asset || offline || view?.error) {
      play(false)
      return
    }
    if (!view?.url) return
    if (asset.kind === 'image') {
      const timer = setTimeout(next, scene.durationSeconds * 1000)
      return () => clearTimeout(timer)
    }
    const player = video.current
    if (player) {
      if (player.currentTime >= clip.start + scene.durationSeconds - 0.03)
        player.currentTime = clip.start
      void player.play().catch(() => play(false))
    }
  }, [playing, view?.url, index, asset?.id, offline, view?.error])
  const cursor = Math.max(0, Math.min(scene.durationSeconds, rounded(playhead - clip.start)))
  const split = () => {
    const rest = rounded(scene.durationSeconds - cursor)
    const cut = rounded(clip.start + cursor)
    if (cursor < 0.1 || rest < 0.1) return
    replaceShots(
      [
        ...p.scenes.slice(0, index),
        {
          ...scene,
          durationSeconds: cursor,
          clip: { ...clip, cues: cues.filter((c) => c.at < cut) },
        },
        {
          ...scene,
          id: crypto.randomUUID(),
          durationSeconds: rest,
          subtitle: cues.filter((c) => c.at < cut).at(-1)?.text ?? scene.subtitle,
          clip: { ...clip, start: cut, cues: cues.filter((c) => c.at >= cut) },
        },
        ...p.scenes.slice(index + 1),
      ],
      index + 1,
    )
  }
  const pickScene = (i: number) => {
    play(false)
    setPreviewIndex(null)
    update({ video: { ...options, selectedScene: i } })
  }
  const running = tasks.find((t) => t.status === 'running' || t.status === 'queued')
  return (
    <div className="video-studio">
      {rail(
        <fieldset disabled={disabled}>
          <div className="video-resource">
            <span title={directory}>{shortPath(root, directory)}</span>
            <button onClick={() => setShowDirectory(true)}>看目录</button>
          </div>
          <VideoTargets
            options={options}
            update={(next) => {
              const platform = next.platforms[0]
              const available = videoAspects(next.platforms)
              const aspectRatio = available.find((r) => r === ratio) ?? available[0]
              update({
                video: { ...options, ...next },
                brief: { ...p.brief, platform, aspectRatio },
              })
            }}
          />
          <section>
            <h4>
              输入素材<button onClick={() => void material()}>＋ 添加</button>
            </h4>
            {assets.map((a) => {
              const used =
                [...p.scenes, ...history.flatMap((v) => v.scenes)].some(
                  (s) => s.assetId === a.id,
                ) ||
                p.renderSettings?.narrationAssetId === a.id ||
                p.renderSettings?.musicAssetId === a.id ||
                a.path === p.source.path
              const absent = missing.includes(a.id)
              return (
                <div className="video-resource" key={a.id}>
                  <button
                    className="video-resource-file"
                    title={a.path}
                    onClick={() =>
                      absent ? void material(a) : void window.cclinkStudio.fs.openPath(a.path)
                    }
                  >
                    {a.fileName}
                    <small>
                      {absent ? '缺失 · 重新关联' : a.storage === 'reference' ? '引用' : '已归档'} ·{' '}
                      {shortPath(root, a.path)}
                    </small>
                  </button>
                  {!absent && (
                    <button title="引用到 Agent" onClick={() => void citeFile(root, a.path)}>
                      @
                    </button>
                  )}
                  {!used && (
                    <button
                      title="从工程移除，保留文件"
                      onClick={() => update({ assets: assets.filter((item) => item.id !== a.id) })}
                    >
                      ×
                    </button>
                  )}
                </div>
              )
            })}
            <button onClick={() => void citeFile(root, directory + '/video-project.json')}>
              @ 将工程交给 Agent
            </button>
          </section>
          <section>
            <h4>
              过程版本
              <button disabled={dirty} onClick={() => update({ versions: remember() })}>
                保留当前版
              </button>
            </h4>
            <small>
              当前 · {p.scenes.length} 段 · {duration(p.scenes)} 秒
            </small>
            {[...history].reverse().map((v, i) => (
              <button
                key={i}
                className="video-version"
                disabled={dirty}
                onClick={() => replaceShots(v.scenes, 0, v.settings)}
              >
                {v.label} ↶
              </button>
            ))}
          </section>
          <section>
            <h4>成片与交付</h4>
            {tasks.slice(0, 6).map((t) => (
              <div key={t.id}>
                <button
                  className="video-version"
                  title={t.errorMessage ?? t.outputPath}
                  onClick={() =>
                    t.status === 'succeeded'
                      ? void window.cclinkStudio.fs.openPath(t.outputPath)
                      : info(t.errorMessage ?? '正在生成成片')
                  }
                >
                  {t.status === 'succeeded'
                    ? t.outputPath.split('/').pop()
                    : t.status === 'failed'
                      ? '导出失败 · 查看原因'
                      : '生成中 ' + t.progress + '%'}
                </button>
                {t.status === 'failed' && (
                  <button
                    disabled={
                      disabled || dirty || renderActive || !ready || !!runtimeError || !!warnings
                    }
                    onClick={() => void retry(t)}
                  >
                    重试导出
                  </button>
                )}
              </div>
            ))}
          </section>
        </fieldset>,
      )}
      <header>
        <div>
          {!projects && (
            <button onClick={() => useUIStore.getState().showPanel('video-creation')}>
              素材栏
            </button>
          )}
          <strong>{p.title}</strong> <small>{duration(p.scenes)} 秒</small>
        </div>
        <div>
          {options.kind === 'footage' && (
            <button
              disabled={disabled || dirty || !!missing.length}
              onClick={() => void suggestRecordingCut(root, directory, !!options.summary)}
            >
              {options.summary ? '让 Agent 缩短' : '让 Agent 粗剪'}
            </button>
          )}
          {options.kind === 'outline' && (
            <button disabled={disabled || dirty} onClick={() => void voiceover()}>
              {p.renderSettings?.narrationAssetId ? '重新配音' : '本地配音'}
            </button>
          )}
          {options.kind === 'outline' && (
            <button
              disabled={disabled}
              onClick={() =>
                update({ video: { ...options, stage: storyboard ? 'edit' : 'storyboard' } })
              }
            >
              {storyboard ? '剪辑预览 →' : '口播与画面'}
            </button>
          )}
          <button disabled={!dirty || disabled} onClick={() => void save()}>
            {busy ? '保存中…' : dirty ? '保存修改' : '已保存'}
          </button>
          <button
            className="primary"
            title={runtimeError || undefined}
            disabled={disabled || !ready || dirty || renderActive || !!runtimeError}
            onClick={() => void exportPackage()}
          >
            {running ? '导出 ' + running.progress + '%' : '导出发布包'}
          </button>
        </div>
      </header>
      {runtimeError && <ExternalToolCard toolId="ffmpeg" onReady={runtime} />}
      {(error || message) && (
        <div role="alert" onClick={() => info('')}>
          {error || message}
        </div>
      )}
      {missing.length > 0 && (
        <div role="alert">
          有素材缺失，已保留剪辑和字幕。
          <button onClick={() => void material(assets.find((a) => missing.includes(a.id)))}>
            重新定位文件
          </button>
        </div>
      )}
      <main>
        <fieldset disabled={disabled} className="video-edit">
          {!storyboard && (
            <div className="video-controls">
              {ratios.map((r) => (
                <button
                  key={r}
                  aria-pressed={r === ratio}
                  onClick={() => update({ brief: { ...p.brief, aspectRatio: r } })}
                >
                  {r === '16:9' ? '横屏' : '竖屏'} {r}
                </button>
              ))}
              {ratio === '9:16' && (
                <button aria-pressed={safe} onClick={() => setSafe(!safe)}>
                  安全区
                </button>
              )}
              <button
                disabled={!view?.url}
                onClick={() =>
                  update({ video: { ...options, coverAt: Math.max(0, rounded(before + cursor)) } })
                }
              >
                设为封面{options.coverAt !== undefined ? ' · ' + options.coverAt + 's' : ''}
              </button>
            </div>
          )}
          {!storyboard && (
            <div className="video-view">
              {!asset
                ? '请为当前片段选择画面'
                : offline
                  ? '原素材缺失'
                  : (view?.error ??
                    (!view?.url ? (
                      '加载中…'
                    ) : (
                      <div className={'video-frame ' + (ratio === '9:16' ? 'portrait' : '')}>
                        {asset.kind === 'image' ? (
                          <img
                            src={view.url}
                            style={{ objectPosition: clip.focus * 100 + '% center' }}
                          />
                        ) : (
                          <video
                            ref={video}
                            className={options.frame ? 'video-source' : ''}
                            src={view.url}
                            playsInline
                            style={{ objectPosition: clip.focus * 100 + '% center' }}
                            onLoadedMetadata={(e) => {
                              e.currentTarget.currentTime = clip.start
                            }}
                            onTimeUpdate={(e) => {
                              const time = e.currentTarget.currentTime
                              seek(time)
                              if (playing && time >= clip.start + scene.durationSeconds) next()
                            }}
                            onEnded={() => {
                              if (playing) next()
                            }}
                            onError={() => info('视频解码失败，请检查原文件或转码为 MP4')}
                          />
                        )}
                        {options.frame && asset.kind === 'video' && (
                          <ScreenPreview
                            video={video}
                            frame={options.frame}
                            portrait={ratio === '9:16'}
                            safe={safe}
                          />
                        )}
                        {caption && (
                          <span
                            className={
                              options.frame
                                ? ratio === '9:16' && options.frame.split
                                  ? 'middle'
                                  : 'lower'
                                : ''
                            }
                          >
                            {caption}
                          </span>
                        )}
                      </div>
                    )))}
            </div>
          )}
          {!storyboard && (
            <div className="video-controls">
              <button disabled={!view?.url} onClick={() => play(!playing)}>
                {playing ? '暂停' : '播放'}
              </button>
              <input
                type="range"
                aria-label="播放位置"
                min={0}
                max={scene.durationSeconds}
                step={0.1}
                value={Math.max(0, cursor)}
                onChange={(e) => {
                  const time = clip.start + Number(e.target.value)
                  if (video.current) video.current.currentTime = time
                  seek(time)
                }}
              />
              <small>
                {Math.max(0, cursor)} / {scene.durationSeconds}s
              </small>
              <button
                disabled={
                  clip.locked ||
                  cursor < 0.1 ||
                  cursor >= scene.durationSeconds ||
                  p.scenes.length >= 100
                }
                onClick={split}
              >
                分割
              </button>
            </div>
          )}
          {options.kind === 'footage' && (
            <FrameControls
              frame={options.frame}
              set={(frame) => update({ video: { ...options, frame } }, false)}
            />
          )}
          {warnings && <p role="alert">{warnings}</p>}
          {options.summary && (
            <details className="video-settings">
              <summary>Agent 剪辑说明与删减记录</summary>
              <p>{options.summary}</p>
              {options.readings?.length ? (
                <p>
                  关键读数 ·{' '}
                  {options.readings
                    .map((r) => r.label + ' ' + r.value + '（' + r.at + 's）')
                    .join('、')}
                </p>
              ) : null}
              {p.scenes.map((s, i) => {
                const prev = p.scenes[i - 1],
                  end = prev ? (prev.clip?.start ?? 0) + prev.durationSeconds : 0
                const start = s.clip?.start ?? 0
                return (
                  <p key={s.id}>
                    {start - end > 0.05 && (
                      <small>
                        略去 {rounded(end)}–{start} 秒 ·{' '}
                      </small>
                    )}
                    {start}–{rounded(start + s.durationSeconds)} 秒 · {s.clip?.reason}
                  </p>
                )
              })}
            </details>
          )}
          <div className="video-timeline">
            {p.scenes.map((s, i) => (
              <button key={s.id} aria-pressed={i === index} onClick={() => pickScene(i)}>
                {review(s).length > 0 && <span title="画面突变，检查弹窗或切屏">⚠ </span>}
                {s.clip?.locked ? '🔒 ' : ''}
                {i + 1} · {s.durationSeconds}s
                <small>
                  {s.clip?.cues?.[0]?.text || s.subtitle || s.visualDescription || '片段'}
                </small>
              </button>
            ))}
          </div>
          <div className="video-controls">
            <b>第 {index + 1} 段</b>
            {options.kind === 'outline' &&
              ([-1, 1] as const).map((delta) => {
                const to = index + delta
                return (
                  <button
                    key={delta}
                    disabled={clip.locked || !p.scenes[to] || p.scenes[to].clip?.locked}
                    onClick={() => {
                      const scenes = p.scenes.slice()
                      scenes.splice(index, 1)
                      scenes.splice(to, 0, scene)
                      replaceShots(scenes, to)
                    }}
                  >
                    {delta < 0 ? '上移' : '下移'}
                  </button>
                )
              })}
            <button
              aria-pressed={clip.locked}
              onClick={() => editScene({ clip: { ...clip, locked: !clip.locked } }, true)}
            >
              {clip.locked ? '解锁' : '锁定'}
            </button>
            <button
              disabled={clip.locked || p.scenes.length === 1}
              onClick={() =>
                replaceShots(
                  p.scenes.filter((s) => s.id !== scene.id),
                  Math.max(0, index - 1),
                )
              }
            >
              移除片段
            </button>
          </div>
          {review(scene).length > 0 && (
            <div className="video-controls">
              检查切屏或弹窗
              {review(scene).map((t) => (
                <button key={t} onClick={() => jump(t)}>
                  原片 {t}s
                </button>
              ))}
            </div>
          )}
          {scene.clip?.reason && <p>{scene.clip.reason}</p>}
          <Evidence
            cues={cues}
            locked={clip.locked}
            seek={jump}
            change={(next) => editScene({ clip: { ...clip, cues: next } })}
          />
          {options.kind === 'footage' && (
            <button
              disabled={
                clip.locked ||
                cues.length >= 30 ||
                cursor >= scene.durationSeconds ||
                cues.some((c) => c.at === rounded(playhead))
              }
              onClick={() =>
                editScene({
                  clip: {
                    ...clip,
                    cues: [
                      ...cues,
                      {
                        at: rounded(playhead),
                        text: '新字幕',
                        region: '画面' as const,
                        checked: false,
                      },
                    ].sort((a, b) => a.at - b.at),
                  },
                })
              }
            >
              在此处加字幕
            </button>
          )}
          <fieldset className="video-fields" disabled={clip.locked}>
            <label>
              画面
              <select
                value={scene.assetId ?? ''}
                onChange={(e) =>
                  editScene(
                    {
                      assetId: e.target.value || null,
                      materialKind: e.target.value ? 'workspace' : 'unassigned',
                      clip: { ...clip, start: 0, cues: [] },
                    },
                    true,
                  )
                }
              >
                <option value="">选择素材</option>
                {assets
                  .filter((a) => a.kind !== 'audio')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fileName}
                    </option>
                  ))}
              </select>
            </label>
            <button onClick={() => void material()}>添加素材</button>
            {asset?.kind === 'video' && (
              <label>
                原片入点（秒）
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={clip.start}
                  onChange={(e) => editScene({ clip: { ...clip, start: Number(e.target.value) } })}
                />
              </label>
            )}
            <label>
              时长（秒）
              <input
                type="number"
                step={0.1}
                min={0.1}
                value={scene.durationSeconds}
                onChange={(e) => editScene({ durationSeconds: Number(e.target.value) })}
              />
            </label>
            {!options.frame && (
              <label>
                取景位置
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={clip.focus}
                  onChange={(e) => editScene({ clip: { ...clip, focus: Number(e.target.value) } })}
                />
              </label>
            )}
            {options.kind === 'outline' && (
              <label className="wide">
                口播
                <textarea
                  aria-label="口播"
                  rows={3}
                  value={scene.narration}
                  onChange={(e) => editScene({ narration: e.target.value })}
                />
              </label>
            )}
            <label className="wide">
              {cues.length ? '片段开头字幕（首条证据字幕前）' : '字幕'}
              <input
                placeholder="输入这一段的字幕"
                value={scene.subtitle}
                onChange={(e) => editScene({ subtitle: e.target.value })}
              />
            </label>
          </fieldset>
          {options.kind === 'outline' && (
            <MediaWorkflowPanels
              draft={p}
              dirty={dirty}
              save={save}
              selectedScene={scene}
              mutate={mutate}
              importSupportingAsset={(target) => material(undefined, target)}
              replaceScenes={(proposal) => {
                play(false)
                setPreviewIndex(null)
                update(
                  {
                    versions: remember(),
                    title: proposal.title,
                    scenes: proposal.scenes.map((s) => ({ ...s, clip: { ...clipDefault } })),
                    video: { ...options, selectedScene: 0 },
                  },
                  false,
                )
              }}
            />
          )}
          {voice && (
            <div className="video-controls">
              <span>旁白试听</span>
              {speech?.url ? (
                <audio aria-label="旁白试听" controls preload="metadata" src={speech.url} />
              ) : (
                <small>{speech?.error ?? '载入音频…'}</small>
              )}
            </div>
          )}
          <div className="video-controls">
            <label>
              配乐{' '}
              <select
                aria-label="背景音乐"
                value={options.ambient ? 'ambient' : (p.renderSettings?.musicAssetId ?? '')}
                onChange={(e) =>
                  update({
                    video: { ...options, ambient: e.target.value === 'ambient' },
                    renderSettings: {
                      ...p.renderSettings!,
                      musicAssetId: e.target.value === 'ambient' ? null : e.target.value || null,
                    },
                  })
                }
              >
                <option value="">无</option>
                <option value="ambient">轻拨弦 · 本地合成</option>
                {assets
                  .filter((a) => a.kind === 'audio')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.fileName}
                    </option>
                  ))}
              </select>
            </label>
            <small>
              导出 {ratios.join('、')} · MP4、封面、字幕、配文{options.mutedCopy ? '、无声版' : ''}
            </small>
          </div>
        </fieldset>
      </main>
      {showDirectory && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal()
          }}
          onClose={() => setShowDirectory(false)}
        >
          <h3>{shortPath(root, directory)}</h3>
          <p>video-project.json · 修订 {p.revision}</p>
          <p>素材/</p>
          {assets
            .filter((a) => a.storage !== 'reference')
            .map((a) => (
              <p key={a.id}>{shortPath(directory, a.path)}</p>
            ))}
          <p>成片/ · 已导出 {tasks.filter((t) => t.status === 'succeeded').length} 个版本</p>
          <h4>项目内引用</h4>
          {assets
            .filter((a) => a.storage === 'reference')
            .map((a) => (
              <p key={a.id}>{shortPath(root, a.path)}</p>
            ))}
          <div className="video-controls">
            <button onClick={() => void window.cclinkStudio.fs.openPath(directory)}>
              打开文件夹
            </button>
            <button onClick={() => setShowDirectory(false)}>关闭</button>
          </div>
        </dialog>
      )}
    </div>
  )
}
