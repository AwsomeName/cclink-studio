import { StoryboardReview } from './StoryboardReview'
import type { VideoContext } from '../agent-conversations/bound-tab-context'
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalToolCard } from '../../components/external-tools/ExternalToolCard'
import { ScreenPreview, Evidence } from './VideoFraming'
import { VideoCanvasFraming } from './VideoCanvasFraming'
import {
  FinderButton,
  OutputButton,
  openVideoFile,
  outputTarget,
  videoFileMenu,
  videoFileTarget,
} from './video-file-actions'
import { useTimelineAudio } from './use-timeline-audio'
import { VideoTimelineTracks } from './VideoTimelineTracks'
import { VideoOutlineView } from './VideoOutlineView'
import { VideoExportPreflight } from './VideoExportPreflight'
import type { VideoCue, VideoOutline, VideoSettings } from '@shared/media-production/video-creation'
import {
  checkCaptions,
  fullFrame,
  platformAspectRatio,
  trimClip,
} from '@shared/media-production/video-creation'
import {
  CURRENT_VERSION_ID,
  deleteProjectVersion,
  deriveNewVersion,
  listProjectVersions,
  patchVersionSlice,
  platformShortLabel,
  resolveVersionSlice,
  totalScenesDuration,
  VIDEO_PLATFORMS,
} from '@shared/media-production/video-versions'
import type {
  MediaProject,
  MediaProjectAsset,
  MediaProjectPlatform,
  MediaProjectScene,
} from '@shared/media-production/media-project-types'
import type { MediaRenderTask } from '@shared/media-production/media-render-types'
import {
  askVideoAgent,
  chooseMaterial,
  citeFile,
  closeVersionTabs,
  openVideo,
  rebindPromotedVersionTab,
  shortPath,
  suggestRecordingCut,
  useVideoRail,
  VideoPlatformRow,
} from './video-navigation'
import { useUIStore } from '../../stores/ui-store'
import './video-studio.css'

interface Props {
  reportContext?: (context: VideoContext) => void
  project: MediaProject
  versionId: string
  isActiveTab: boolean
  directory: string
  missing: string[]
  dirty: boolean
  busy: boolean
  error: string | null
  voiceover: () => Promise<void>
  mutate: (recipe: (current: MediaProject) => MediaProject) => void
  save: (override?: MediaProject) => Promise<boolean>
  update: (next: Partial<MediaProject>, commit?: boolean) => void
}

const rounded = (seconds: number) => Math.round(seconds * 10) / 10
const clipDefault: NonNullable<MediaProjectScene['clip']> = {
  start: 0,
  focus: 0.5,
  locked: false,
}

function usePreview(workspacePath: string, projectId: string, asset?: MediaProjectAsset) {
  const [result, setResult] = useState<{ path: string; url?: string; error?: string }>()
  const path = asset?.path
  const assetId = asset?.id
  const kind = asset?.kind
  useEffect(() => {
    setResult(undefined)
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
        else
          setResult({
            path,
            error:
              (file.kind === 'media' || file.kind === 'unsupported' ? file.reason : undefined) ||
              '无法内嵌预览此素材',
          })
      })
      .catch((reason: unknown) => {
        if (!obsolete)
          setResult({
            path,
            error: reason instanceof Error ? reason.message : '文件不可读取，请重新关联素材',
          })
      })
    return () => {
      obsolete = true
    }
  }, [path, workspacePath, projectId, kind, assetId])
  return result?.path === path ? result : undefined
}

function buildEffectiveOutline(settings: VideoSettings, scenes: MediaProjectScene[]): VideoOutline {
  if (settings.outline && settings.outline.chapters.length > 0) return settings.outline
  return {
    source: settings.summary ? 'ai-inferred' : 'user-authored',
    goal: settings.summary ?? '',
    chapters: scenes.map((s, idx) => ({
      id: `ch-${s.id}`,
      title: s.subtitle || s.visualDescription || `第 ${idx + 1} 幕`,
      summary: s.narration || s.subtitle || '',
      sceneIds: [s.id],
    })),
  }
}

export function VideoEditor({
  project: p,
  reportContext,
  versionId,
  isActiveTab,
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
  const versions = useMemo(() => listProjectVersions(p), [p])
  const slice = useMemo(() => resolveVersionSlice(p, versionId), [p, versionId])
  const scenes = slice.scenes
  const options = slice.settings
  const platform = slice.platform
  const ratio = slice.aspectRatio
  const effectiveOutline = useMemo(() => buildEffectiveOutline(options, scenes), [options, scenes])

  const [viewMode, setViewMode] = useState<'video' | 'outline'>(
    options.viewMode ?? (options.stage === 'storyboard' ? 'outline' : 'video'),
  )
  const [titleInput, setTitleInput] = useState(p.title)
  useEffect(() => {
    setTitleInput(p.title)
  }, [p.title])
  const [controlsOpen, setControlsOpen] = useState(false)
  const [framingMode, setFramingMode] = useState(false)
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [showDiffBar, setShowDiffBar] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [preflightOpen, setPreflightOpen] = useState(false)
  const [safe, setSafe] = useState(false)
  const [voiceTrackMuted, setVoiceTrackMuted] = useState(Boolean(options.audioMuted))
  const [bgmTrackMuted, setBgmTrackMuted] = useState(Boolean(options.bgmMuted))
  const [showDirectory, setShowDirectory] = useState(false)
  const [message, info] = useState('')
  const [pending, setPending] = useState(false)
  const [ledger, setLedger] = useState<{ tasks: MediaRenderTask[]; error?: string } | null>(null)
  const [readAttempt, setReadAttempt] = useState(0)
  const tasks = useMemo(() => ledger?.tasks.filter((t) => !t.review) ?? [], [ledger])
  const [playhead, seek] = useState(0)
  const [playing, play] = useState(false)
  const [previewIndex, setPreviewIndex] = useState<number | null>(null)
  const [nativeVideoAspect, setNativeVideoAspect] = useState<number | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const audition = useRef<HTMLAudioElement>(null)
  const [playingUrl, setPlayingUrl] = useState<string>()
  const pendingSeekRef = useRef<{
    sceneId: string
    assetId?: string | null
    path?: string
    at: number
    continuous?: boolean
  } | null>(null)

  useEffect(() => {
    setVoiceTrackMuted(Boolean(options.audioMuted))
  }, [options.audioMuted])

  useEffect(() => {
    setBgmTrackMuted(Boolean(options.bgmMuted))
  }, [options.bgmMuted])

  useEffect(() => {
    setPreviewIndex((prev) => (prev !== null && prev >= scenes.length ? null : prev))
  }, [scenes.length])

  const disabled = busy || pending
  const assets = p.assets ?? []
  const videoAssets = assets.filter((a) => a.kind === 'video')
  const index = Math.max(0, Math.min(previewIndex ?? options.selectedScene, scenes.length - 1))
  const scene = scenes[index]
  const clip = scene?.clip ?? clipDefault
  const asset = assets.find((a) => a.id === scene?.assetId)
  const isPrimaryRecording = Boolean(
    asset?.kind === 'video' && (asset.path === p.source.path || videoAssets.length <= 1),
  )
  const offline = asset && missing.includes(asset.id)
  const view = usePreview(root, p.id, offline ? undefined : asset)
  const voice = assets.find(
    (a) => a.kind === 'audio' && a.id === p.renderSettings?.narrationAssetId,
  )
  const speech = usePreview(root, p.id, voice)
  const bgmAsset = assets.find((a) => a.kind === 'audio' && a.id === p.renderSettings?.musicAssetId)
  const bgmMissing = Boolean(bgmAsset && missing.includes(bgmAsset.id))
  const music = usePreview(root, p.id, bgmMissing ? undefined : bgmAsset)
  const cues: VideoCue[] = scene?.clip?.cues ?? []
  const totalSeconds = totalScenesDuration(scenes)
  const before = totalScenesDuration(scenes.slice(0, index))
  const cursor = scene
    ? Math.max(0, Math.min(scene.durationSeconds, rounded(playhead - clip.start)))
    : 0
  const globalTime = rounded(before + cursor)
  // A play request can precede the first frame or remain pending during buffering.
  const transport = {
    playing:
      playing && isActiveTab && !!view?.url && (asset?.kind === 'image' || playingUrl === view.url),
    seconds: globalTime,
  }
  useLayoutEffect(() => {
    if (!playing || !isActiveTab || playingUrl !== view?.url) setPlayingUrl(undefined)
  }, [playing, isActiveTab, playingUrl, view?.url])
  const { ref: voiceAudioRef } = useTimelineAudio({
    ...transport,
    url: speech?.url,
    muted: voiceTrackMuted,
  })
  const { ref: bgmAudioRef, error: bgmError } = useTimelineAudio({
    ...transport,
    url: music?.url,
    muted: bgmTrackMuted,
    loop: true,
    volume: p.renderSettings?.musicVolume ?? 0.18,
  })
  useLayoutEffect(() => {
    play(false)
  }, [isActiveTab, versionId])

  useLayoutEffect(() => {
    const player = video.current
    return () => player?.pause()
  }, [isActiveTab, versionId, view?.url, viewMode])
  useLayoutEffect(() => {
    const sample = audition.current
    return () => sample?.pause()
  }, [isActiveTab, versionId, viewMode, inspectorOpen, speech?.url])
  useLayoutEffect(() => {
    if (isActiveTab && slice.id === versionId)
      reportContext?.({
        directory,
        title: p.title,
        projectId: p.id,
        versionId: slice.id,
        versionLabel: slice.label,
        platform,
        aspectRatio: ratio,
        scene: scene ? { id: scene.id, number: index + 1 } : undefined,
        seconds: globalTime,
      })
  }, [
    isActiveTab,
    reportContext,
    directory,
    p.id,
    p.title,
    slice.id,
    slice.label,
    versionId,
    platform,
    ratio,
    scene,
    index,
    globalTime,
  ])

  const review = (s: MediaProjectScene) => {
    const start = s.clip?.start ?? 0
    return (options.reviewTimes ?? []).filter(
      (t) =>
        t >= start &&
        t < start + s.durationSeconds &&
        s.assetId === assets.find((a) => a.path === p.source.path)?.id,
    )
  }
  const caption = cues.filter((c) => c.at <= playhead).at(-1)?.text ?? scene?.subtitle ?? ''

  const commitSlice = (
    patch: Parameters<typeof patchVersionSlice>[2],
    persistImmediately = true,
  ) => {
    const nextProject = patchVersionSlice(p, versionId, patch)
    update(nextProject, persistImmediately)
  }

  const editSceneAt = (sceneIdx: number, patch: Partial<MediaProjectScene>, commit = false) => {
    const nextScenes = scenes.map((s, i) => (i === sceneIdx ? { ...s, ...patch } : s))
    commitSlice({ scenes: nextScenes, settings: { ...options, selectedScene: sceneIdx } }, commit)
  }

  const editScene = (patch: Partial<MediaProjectScene>, commit = false) => {
    editSceneAt(index, patch, commit)
  }

  const pendingForScene = () => {
    const pending = pendingSeekRef.current
    return pending &&
      pending.sceneId === scene?.id &&
      pending.assetId === scene.assetId &&
      pending.path === asset?.path
      ? pending
      : null
  }

  const jump = (at: number, targetSceneIdx?: number) => {
    play(false)
    const target = scenes[targetSceneIdx ?? index]
    pendingSeekRef.current = target
      ? {
          sceneId: target.id,
          assetId: target.assetId,
          path: assets.find((item) => item.id === target.assetId)?.path,
          at,
        }
      : null
    if (targetSceneIdx !== undefined && targetSceneIdx !== index) {
      setPreviewIndex(targetSceneIdx)
    }
    if (
      video.current &&
      video.current.readyState >= 1 &&
      (targetSceneIdx === undefined || targetSceneIdx === index)
    ) {
      video.current.currentTime = at
      pendingSeekRef.current = null
    }
    seek(at)
  }

  const seekGlobal = (targetSeconds: number) => {
    play(false)
    let acc = 0
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i]
      if (targetSeconds <= acc + s.durationSeconds || i === scenes.length - 1) {
        const local = Math.max(0, Math.min(s.durationSeconds, targetSeconds - acc))
        const targetTime = rounded((s.clip?.start ?? 0) + local)
        jump(targetTime, i)
        return
      }
      acc += s.durationSeconds
    }
  }

  const pickScene = (i: number) => {
    jump(scenes[i]?.clip?.start ?? 0, i)
  }

  const handlePlatformChange = (nextPlatform: MediaProjectPlatform) => {
    const nextAspect = platformAspectRatio(nextPlatform)
    commitSlice(
      {
        platform: nextPlatform,
        aspectRatio: nextAspect,
        settings: { ...options, platforms: [nextPlatform] },
      },
      true,
    )
  }

  const handleDeriveVersion = async (targetPlatform?: MediaProjectPlatform) => {
    const nextPlatform =
      targetPlatform ??
      VIDEO_PLATFORMS.find((item) => !versions.some((v) => v.platform === item.id))?.id ??
      platform
    const id = crypto.randomUUID()
    const derived = deriveNewVersion(p, {
      fromVersionId: versionId,
      platform: nextPlatform,
      id,
    })
    const ok = await save(derived.project)
    if (!ok) return
    void openVideo(root, { id: p.id, title: p.title }, undefined, {
      id: derived.version.id,
      label: derived.version.label,
    })
  }

  const handleDeleteVersion = async (targetVersionId: string, label: string) => {
    if (versions.length <= 1) {
      info('至少需要保留一个版本')
      return
    }
    if (!window.confirm(`删除版本「${label}」？`)) return
    const result = deleteProjectVersion(p, targetVersionId)
    if (!result) return
    const ok = await save(result.project)
    if (!ok) return
    closeVersionTabs(root, p.id, targetVersionId)
    const fallbackSlice = resolveVersionSlice(result.project, result.fallbackVersionId)
    const rebound = result.promotedVersionId
      ? rebindPromotedVersionTab(
          root,
          p.id,
          result.promotedVersionId,
          `${p.title} · ${fallbackSlice.label}`,
        )
      : false
    if (targetVersionId === versionId && !rebound) {
      void openVideo(root, { id: p.id, title: p.title }, undefined, {
        id: result.fallbackVersionId,
        label: fallbackSlice.label,
      })
    }
  }

  const material = async (old?: MediaProjectAsset, target?: 'logo' | 'music' | 'narration') => {
    const path = await chooseMaterial(root, old?.kind === 'video', target)
    if (!path) return
    if (
      !old &&
      !target &&
      /(?:^|[\\/])成片[\\/]/.test(path) &&
      !window.confirm(
        '所选文件位于「成片/」目录，可能是已烧录字幕和裁切的导出视频。二次导入会导致双层叠字与画质受损，仍要导入吗？',
      )
    ) {
      return
    }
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
        const nextProject = patchVersionSlice(
          {
            ...p,
            assets: existing ? assets : [...assets, added],
            renderSettings: { ...p.renderSettings!, [field]: existing?.id ?? added.id },
          },
          versionId,
          target === 'music' ? { settings: { ...options, ambient: false } } : {},
        )
        update(nextProject, true)
        return
      }
      if (!old && assets.some((a) => a.path === added.path)) throw new Error('该素材已在工程内')
      const nextAssets = old
        ? assets.map((a) => (a.id === old.id ? { ...added, id: old.id } : a))
        : [...assets, added]
      // If current project has only 1 empty placeholder scene and user adds a first video/image, bind it immediately!
      const shouldAutoBind =
        !old && added.kind !== 'audio' && scenes.length === 1 && !scenes[0].assetId
      const nextProject = shouldAutoBind
        ? patchVersionSlice({ ...p, assets: nextAssets }, versionId, {
            scenes: [
              {
                ...scenes[0],
                assetId: added.id,
                materialKind: 'workspace',
                clip: { start: 0, focus: 0.5, locked: false },
              },
            ],
          })
        : { ...p, assets: nextAssets }
      update(nextProject, true)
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
    scenes,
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

  const { outputs, unassigned, recentTasks } = useMemo(() => {
    const outputs = new Map<string, MediaRenderTask>()
    const unassigned = new Set<MediaRenderTask>()
    for (const task of tasks) {
      if (task.status !== 'succeeded' || task.projectId !== p.id || task.workspacePath !== root)
        continue
      const version = versions.find((v) => v.id === task.versionId)
      // A promoted head or shifted legacy entry can reuse the same position.
      if (
        !version ||
        !task.versionLabel ||
        ((version.id === CURRENT_VERSION_ID || /^legacy-v-\d+$/.test(version.id)) &&
          task.versionLabel !== version.label)
      ) {
        unassigned.add(task)
        continue
      }
      const previous = outputs.get(version.id)
      if (!previous || task.updatedAt > previous.updatedAt) outputs.set(version.id, task)
    }
    // Keep the usual four entries plus older outputs with no version-row link.
    const recentTasks = tasks.filter((task, i) => i < 4 || unassigned.has(task))
    return { outputs, unassigned, recentTasks }
  }, [tasks, versions, root, p.id])

  const ledgerIssue = !ledger ? '正在读取成片任务…' : ledger.error
  const historyNotice = unassigned.size
    ? '有历史成片，但无法确认属于该版本，可在编辑控制的最近导出记录中查看'
    : undefined
  const renderActive = tasks.some((t) => t.status === 'running' || t.status === 'queued')
  useEffect(() => {
    if (!isActiveTab) {
      setLedger(null)
      return
    }
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const result = await window.cclinkStudio.mediaRender.listTasks(root, p.id)
        if (!active) return
        if (!result.success) throw new Error(result.error.message)
        setLedger({ tasks: result.tasks })
        if (result.tasks.some((t) => t.status === 'running' || t.status === 'queued'))
          timer = setTimeout(load, 1200)
      } catch (error) {
        if (active)
          setLedger({
            tasks: [],
            error: '成片任务读取失败，' + (error instanceof Error ? error.message : String(error)),
          })
      }
    }
    void load()
    const off = window.cclinkStudio.mediaProjects.onChanged?.((workspace) => {
      if (workspace === root) setReadAttempt((n) => n + 1)
    })
    return () => {
      off?.()
      active = false
      clearTimeout(timer)
    }
  }, [root, p.id, readAttempt, isActiveTab])

  const refreshTasks = (created?: MediaRenderTask) => {
    setLedger((previous) =>
      created && previous && !previous.error
        ? { tasks: [created, ...previous.tasks.filter((t) => t.id !== created.id)] }
        : null,
    )
    setReadAttempt((attempt) => attempt + 1)
  }

  const retry = async (task: MediaRenderTask) => {
    if (!task.review && !window.confirm('用当前已保存的工程重新导出到 ' + task.outputPath + '？'))
      return
    setPending(true)
    try {
      const result = await window.cclinkStudio.mediaRender.retryTask(root, task.id)
      if (!result.success) throw Error(result.error.message)
      refreshTasks(result.task)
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
      let exportRevision = p.revision
      if (dirty) {
        const ok = await save()
        if (!ok) return
        const latest = await window.cclinkStudio.mediaProjects.get(root, p.id).catch(() => null)
        exportRevision = latest?.success ? latest.project.revision : p.revision + 1
      }
      const stamp = Date.now()
      const outputPath =
        directory +
        '/成片/v' +
        exportRevision +
        '-' +
        ratio.replace(':', 'x') +
        '-' +
        stamp +
        '.mp4'
      const exportRatio = ratio === '16:9' || ratio === '9:16' ? ratio : undefined
      const result = await window.cclinkStudio.mediaRender.createTask({
        workspacePath: root,
        projectId: p.id,
        projectRevision: exportRevision,
        outputPath,
        ...(exportRatio ? { aspectRatio: exportRatio } : {}),
        versionId,
      })
      if (!result.success) throw new Error(ratio + ' ' + result.error.message)
      refreshTasks(result.task)
      setPreflightOpen(false)
      setControlsOpen(true)
      info('已提交导出任务，进度可在左栏「编辑控制」查看')
    } catch (e) {
      info(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
    }
  }

  const togglePlayback = () => {
    if (
      !playing &&
      scene &&
      video.current &&
      video.current.currentTime >= clip.start + scene.durationSeconds - 0.03
    ) {
      seek(clip.start)
      video.current.currentTime = clip.start
    }
    play(!playing)
  }

  const next = () => {
    pendingSeekRef.current = null
    const following = scenes[index + 1]
    if (following) {
      const at = following.clip?.start ?? 0
      // Contiguous cuts in one source need no pause, seek or new play request.
      if (
        video.current &&
        !video.current.paused &&
        following.assetId === asset?.id &&
        Math.abs(at - (clip.start + scene.durationSeconds)) < 0.00001
      ) {
        pendingSeekRef.current = {
          sceneId: following.id,
          assetId: following.assetId,
          path: asset?.path,
          at,
          continuous: true,
        }
      }
      seek(at)
      setPreviewIndex(index + 1)
    } else {
      play(false)
      video.current?.pause()
    }
  }

  useEffect(() => {
    if (!playing || !video.current || !scene) return
    const v = video.current
    let id = 0
    const step = () => {
      if (!v.paused) {
        seek(v.currentTime)
        if (v.currentTime >= clip.start + scene.durationSeconds) {
          next()
          return
        }
      }
      id = v.requestVideoFrameCallback(step)
    }
    id = v.requestVideoFrameCallback(step)
    return () => v.cancelVideoFrameCallback(id)
  }, [playing, index, clip.start, scene?.durationSeconds, view?.url])

  useLayoutEffect(() => {
    const pending = pendingForScene()
    const target = pending?.at ?? clip.start
    seek(target)
    const player = video.current
    if (player && player.readyState >= 1) {
      if (!pending?.continuous) player.currentTime = target
      pendingSeekRef.current = null
    } else if (!pending || (asset?.kind !== 'video' && view?.url)) {
      pendingSeekRef.current = null
    }
  }, [index, scene?.id, clip.start, view?.url, asset?.id, asset?.path, asset?.kind])

  const requestVideoPlay = (player: HTMLVideoElement) => {
    player.muted = voiceTrackMuted || Boolean(clip.audioMuted) || Boolean(speech?.url)
    if (!player.paused || player.readyState < 1 || player.error) return
    void player.play().catch((err: unknown) => {
      if (video.current === player && !(err instanceof DOMException && err.name === 'AbortError'))
        play(false)
    })
  }

  useEffect(() => {
    if (!playing || !isActiveTab) {
      video.current?.pause()
      return
    }
    if (!asset || offline || view?.error || !scene) {
      play(false)
      return
    }
    if (!view?.url) return
    if (asset.kind === 'image') {
      const timer = setTimeout(next, scene.durationSeconds * 1000)
      return () => clearTimeout(timer)
    }
    if (video.current) requestVideoPlay(video.current)
  }, [
    playing,
    isActiveTab,
    view?.url,
    index,
    asset?.id,
    offline,
    view?.error,
    voiceTrackMuted,
    clip.audioMuted,
    speech?.url,
  ])

  const split = () => {
    if (!scene) return
    const rest = rounded(scene.durationSeconds - cursor)
    const cut = rounded(clip.start + cursor)
    if (cursor < 0.1 || rest < 0.1) return
    play(false)
    const newSceneId = crypto.randomUUID()
    const nextScenes: MediaProjectScene[] = [
      ...scenes.slice(0, index),
      {
        ...scene,
        durationSeconds: cursor,
        clip: trimClip(clip, clip.start, cut),
      },
      {
        ...scene,
        id: newSceneId,
        durationSeconds: rest,
        subtitle: cues.filter((c) => c.at < cut).at(-1)?.text ?? scene.subtitle,
        clip: trimClip(clip, cut, clip.start + scene.durationSeconds),
      },
      ...scenes.slice(index + 1),
    ].map((s, order) => ({ ...s, order }))
    const nextOutline = options.outline
      ? {
          ...options.outline,
          chapters: options.outline.chapters.map((ch) => {
            const ids = ch.sceneIds ?? []
            const pos = ids.indexOf(scene.id)
            if (pos === -1) return ch
            return {
              ...ch,
              sceneIds: [...ids.slice(0, pos + 1), newSceneId, ...ids.slice(pos + 1)],
            }
          }),
        }
      : undefined
    setPreviewIndex(index + 1)
    commitSlice(
      {
        scenes: nextScenes,
        settings: {
          ...options,
          selectedScene: index + 1,
          ...(nextOutline ? { outline: nextOutline } : {}),
        },
      },
      true,
    )
  }

  const running = tasks.find((t) => t.status === 'running' || t.status === 'queued')
  const unassignedCount = scenes.filter((s) => !s.assetId).length
  const totalReviewTimes = scenes.reduce((sum, s) => sum + review(s).length, 0)
  const hasBgm = Boolean(options.ambient || bgmAsset)
  const bgmLabel = bgmAsset?.fileName ?? ''
  const bgmNotice = bgmMissing
    ? '配乐文件缺失，请重新关联素材'
    : !bgmAsset && options.ambient
      ? '合成配乐仅在导出时生成，预览无声'
      : music?.error || bgmError

  const activeControlsCount = [framingMode, compareOriginal, safe, showDiffBar, hasBgm].filter(
    Boolean,
  ).length

  return (
    <div
      className="video-studio"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.code !== 'Space' || viewMode !== 'video') return
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return
        e.preventDefault()
        togglePlayback()
      }}
    >
      {speech?.url && (
        <audio ref={voiceAudioRef} src={speech.url} preload="auto" style={{ display: 'none' }} />
      )}
      {music?.url && <audio ref={bgmAudioRef} src={music.url} preload="auto" hidden />}
      {isActiveTab &&
        rail(
          <fieldset disabled={disabled} className="video-rail-v2">
            {/* 区块 1：素材 */}
            <section className="video-rail-section">
              <div className="video-rail-head">
                <h4>素材 ({assets.length})</h4>
                <button type="button" className="video-mini-btn" onClick={() => void material()}>
                  ＋ 添加
                </button>
              </div>
              {assets.length === 0 ? (
                <small className="video-rail-empty">
                  暂无素材，点击「＋ 添加」导入录屏、实拍视频或音频
                </small>
              ) : (
                <div className="video-asset-list">
                  {assets.map((a) => {
                    const used =
                      versions.some((v) => v.scenes.some((s) => s.assetId === a.id)) ||
                      p.renderSettings?.narrationAssetId === a.id ||
                      p.renderSettings?.musicAssetId === a.id ||
                      a.path === p.source.path
                    const absent = missing.includes(a.id)
                    const target = videoFileTarget(root, a.path, {
                      label: '在 Finder 中显示素材',
                      disabledReason: absent ? '素材缺失，请先重连' : undefined,
                    })
                    const videoIdx =
                      a.kind === 'video' ? videoAssets.findIndex((v) => v.id === a.id) : -1
                    const badge =
                      videoIdx >= 0
                        ? String.fromCharCode(65 + (videoIdx % 26))
                        : a.kind === 'audio'
                          ? '♪'
                          : '图'
                    return (
                      <div className="video-asset-row" key={a.id} {...videoFileMenu(target)}>
                        <span className={`video-asset-badge kind-${a.kind}`}>{badge}</span>
                        <button
                          type="button"
                          className="video-resource-file"
                          title={a.path}
                          onClick={() => (absent ? void material(a) : void openVideoFile(target))}
                        >
                          {a.fileName}
                          <small>
                            {absent
                              ? '缺失 · 点击重连'
                              : a.storage === 'reference'
                                ? '引用'
                                : '已归档'}
                          </small>
                        </button>
                        <FinderButton target={target} />
                        {!absent && a.kind !== 'audio' && scenes.length < 100 && (
                          <button
                            type="button"
                            className="video-icon-btn"
                            title="追加为新片段到时间轴"
                            onClick={() => {
                              const newSceneId = crypto.randomUUID()
                              const nextIndex = scenes.length
                              const defaultDuration =
                                a.kind === 'video' &&
                                a.path === p.source.path &&
                                options.sourceSeconds
                                  ? Math.max(0.1, Math.min(5, options.sourceSeconds))
                                  : 5
                              const newScene: MediaProjectScene = {
                                id: newSceneId,
                                order: nextIndex,
                                durationSeconds: defaultDuration,
                                clip: { start: 0, locked: false, focus: 0.5 },
                                narration: '',
                                subtitle: '',
                                visualDescription: a.fileName.replace(/\.[^.]+$/, ''),
                                searchTerms: [],
                                generationPrompt: '',
                                materialKind: 'workspace',
                                assetId: a.id,
                              }
                              const nextOutline = options.outline
                                ? {
                                    ...options.outline,
                                    chapters: [
                                      ...options.outline.chapters,
                                      {
                                        id: crypto.randomUUID(),
                                        title: a.fileName.replace(/\.[^.]+$/, '').slice(0, 160),
                                        summary: '',
                                        sceneIds: [newSceneId],
                                      },
                                    ].slice(0, 50),
                                  }
                                : undefined
                              setPreviewIndex(nextIndex)
                              commitSlice(
                                {
                                  scenes: [...scenes, newScene],
                                  settings: {
                                    ...options,
                                    selectedScene: nextIndex,
                                    ...(nextOutline ? { outline: nextOutline } : {}),
                                  },
                                },
                                true,
                              )
                            }}
                          >
                            +
                          </button>
                        )}
                        {!absent && (
                          <button
                            type="button"
                            className="video-icon-btn"
                            title="引用到右侧 Agent"
                            onClick={() => void citeFile(root, a.path, p.id, slice.id)}
                          >
                            @
                          </button>
                        )}
                        {!used && (
                          <button
                            type="button"
                            className="video-icon-btn"
                            title="从工程移除（保留本地文件）"
                            onClick={() =>
                              update({ assets: assets.filter((item) => item.id !== a.id) })
                            }
                          >
                            ×
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* 区块 2：版本迭代（一个版本对应一个中间 Tab，可选择/删除） */}
            <section className="video-rail-section">
              <div className="video-rail-head">
                <h4>版本迭代 ({versions.length})</h4>
                <button
                  type="button"
                  className="video-mini-btn"
                  title="基于当前版本派生一个新迭代 Tab"
                  onClick={() => void handleDeriveVersion(platform)}
                >
                  ＋ 派生
                </button>
              </div>
              {(ledgerIssue || historyNotice) && (
                <small className="video-rail-empty" role={ledger?.error ? 'alert' : 'status'}>
                  {ledgerIssue || historyNotice}
                  {ledger?.error && (
                    <button type="button" className="video-mini-btn" onClick={() => refreshTasks()}>
                      重新读取成片任务
                    </button>
                  )}
                </small>
              )}
              <div className="video-version-list">
                {versions.map((ver) => {
                  const isCurrentTab = ver.id === slice.id
                  const output = outputs.get(ver.id)
                  const target = output
                    ? outputTarget(root, output.outputPath)
                    : videoFileTarget(
                        root,
                        directory,
                        {
                          label: '在 Finder 中打开工程目录',
                          disabledReason: ledgerIssue,
                          missingMessage: '工程目录已删除或移动',
                        },
                        'directory',
                      )
                  return (
                    <div
                      key={ver.id}
                      {...videoFileMenu(target)}
                      className={`video-version-row ${isCurrentTab ? 'active' : ''}`}
                    >
                      <button
                        type="button"
                        className="video-version-open"
                        title={`在中间打开或切换到「${ver.label}」Tab`}
                        onClick={() =>
                          void openVideo(root, { id: p.id, title: p.title }, undefined, {
                            id: ver.id,
                            label: ver.label,
                          })
                        }
                      >
                        <span className="video-version-dot">{isCurrentTab ? '●' : '○'}</span>
                        <span className="video-version-name">{ver.label}</span>
                        <span className="video-version-meta">
                          {ver.aspectRatio} · {ver.durationSeconds}s
                        </span>
                      </button>
                      <OutputButton
                        target={target}
                        unavailable={ledgerIssue || historyNotice || '该版本尚未导出成片'}
                      />
                      <FinderButton target={target} />
                      <button
                        type="button"
                        className="video-icon-btn"
                        disabled={versions.length <= 1}
                        title={
                          versions.length <= 1 ? '至少保留一个版本' : `删除版本「${ver.label}」`
                        }
                        onClick={() => void handleDeleteVersion(ver.id, ver.label)}
                      >
                        ×
                      </button>
                    </div>
                  )
                })}
              </div>
            </section>

            {/* 区块 3：单行单选发布平台与画幅 */}
            <VideoPlatformRow
              platform={platform}
              disabled={disabled}
              onSelect={handlePlatformChange}
              onCreatePlatformTab={() => void handleDeriveVersion()}
            />

            {/* 区块 4：可展开/收起的编辑控制区 */}
            <section className="video-rail-section video-rail-controls-box">
              <button
                type="button"
                className="video-collapse-toggle"
                aria-expanded={controlsOpen}
                onClick={() => setControlsOpen((v) => !v)}
              >
                <span>{controlsOpen ? '▾' : '▸'} 编辑控制</span>
                <small>
                  {activeControlsCount > 0
                    ? `已启用 ${activeControlsCount} 项`
                    : '取景 / 安全区 / 配乐'}
                </small>
              </button>
              {controlsOpen && (
                <div className="video-controls-drawer">
                  <div className="video-control-grid">
                    <button
                      type="button"
                      aria-pressed={framingMode}
                      disabled={
                        viewMode !== 'video' ||
                        !asset ||
                        asset.kind !== 'video' ||
                        !isPrimaryRecording
                      }
                      title={
                        !isPrimaryRecording && asset?.kind === 'video'
                          ? '桌面取景分屏仅作用于主录屏，副素材自动采用原生构图'
                          : undefined
                      }
                      onClick={() => {
                        if (!framingMode && !options.frame) {
                          commitSlice({ settings: { ...options, frame: fullFrame } }, false)
                        }
                        setFramingMode((v) => !v)
                      }}
                    >
                      画布取景遮挡
                    </button>
                    <button
                      type="button"
                      aria-pressed={compareOriginal}
                      disabled={viewMode !== 'video' || !asset}
                      onClick={() => setCompareOriginal((v) => !v)}
                    >
                      原片同帧对照
                    </button>
                    <button
                      type="button"
                      aria-pressed={safe}
                      disabled={ratio !== '9:16'}
                      onClick={() => setSafe((v) => !v)}
                    >
                      手机安全区
                    </button>
                    <button
                      type="button"
                      disabled={!view?.url}
                      onClick={() =>
                        commitSlice({ settings: { ...options, coverAt: globalTime } }, true)
                      }
                    >
                      设封面{options.coverAt !== undefined ? ` (${options.coverAt}s)` : ''}
                    </button>
                    <button
                      type="button"
                      aria-pressed={showDiffBar}
                      disabled={!options.summary}
                      onClick={() => setShowDiffBar((v) => !v)}
                    >
                      剪辑删减说明
                    </button>
                    <button
                      type="button"
                      disabled={disabled || dirty}
                      onClick={() => void voiceover()}
                    >
                      {p.renderSettings?.narrationAssetId ? '重新配音' : '本地配音'}
                    </button>
                    <button
                      type="button"
                      disabled={disabled || dirty || !!missing.length}
                      onClick={() =>
                        void suggestRecordingCut(root, directory, !!options.summary, {
                          projectId: p.id,
                          versionId: slice.id,
                          versionLabel: slice.label,
                          focusHint: `${platformShortLabel(platform)} ${ratio}`,
                        })
                      }
                    >
                      {options.summary ? 'AI 压缩缩短' : 'AI 自动粗剪'}
                    </button>
                    <button type="button" onClick={() => setPreflightOpen(true)}>
                      交付预检
                    </button>
                  </div>

                  <div className="video-control-row">
                    <label>
                      配乐
                      <select
                        aria-label="背景音乐"
                        value={options.ambient ? 'ambient' : (p.renderSettings?.musicAssetId ?? '')}
                        onChange={(e) => {
                          const val = e.target.value
                          if (val) setBgmTrackMuted(false)
                          const nextProject = patchVersionSlice(
                            {
                              ...p,
                              renderSettings: {
                                ...p.renderSettings!,
                                musicAssetId: val === 'ambient' ? null : val || null,
                              },
                            },
                            versionId,
                            {
                              settings: {
                                ...options,
                                ambient: val === 'ambient',
                                ...(val ? { bgmMuted: false } : {}),
                              },
                            },
                          )
                          update(nextProject, true)
                        }}
                      >
                        <option value="">无配乐</option>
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
                    <label className="video-inline-check">
                      <input
                        type="checkbox"
                        checked={options.mutedCopy}
                        onChange={(e) =>
                          commitSlice(
                            { settings: { ...options, mutedCopy: e.target.checked } },
                            true,
                          )
                        }
                      />
                      导出附带无声版
                    </label>
                  </div>

                  <div className="video-control-footer">
                    <button
                      type="button"
                      onClick={() =>
                        void citeFile(root, directory + '/video-project.json', p.id, slice.id)
                      }
                    >
                      @ 工程交给 Agent
                    </button>
                    <button type="button" onClick={() => setShowDirectory(true)}>
                      查看目录
                    </button>
                  </div>

                  {tasks.length > 0 && (
                    <div className="video-control-tasks">
                      <small>最近导出记录</small>
                      {recentTasks.map((t) => (
                        <div key={t.id} className="video-task-item">
                          <button
                            type="button"
                            className="video-version-open"
                            title={t.errorMessage ?? t.outputPath}
                            onClick={() =>
                              t.status === 'succeeded'
                                ? void openVideoFile(outputTarget(root, t.outputPath))
                                : info(t.errorMessage ?? '正在生成成片')
                            }
                          >
                            {t.status === 'succeeded'
                              ? '✓ ' + (t.outputPath.split('/').pop() ?? '成片')
                              : t.status === 'failed'
                                ? '✕ 导出失败'
                                : `⏳ 导出中 ${t.progress}%`}
                          </button>
                          {t.status === 'failed' && (
                            <button
                              type="button"
                              className="video-mini-btn"
                              disabled={disabled || dirty || renderActive || !!runtimeError}
                              onClick={() => void retry(t)}
                            >
                              重试
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </fieldset>,
        )}

      {/* 中间 Tab 极简 1 行顶栏：只有 [ 视频 | 大纲 ] 切换 + 简标 + 导出 */}
      <header className="video-tab-header">
        <div className="video-tab-header-left">
          {!projects && (
            <button type="button" onClick={() => useUIStore.getState().showPanel('video-creation')}>
              侧栏
            </button>
          )}
          <div className="video-mode-switch" role="tablist" aria-label="视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'video'}
              className={viewMode === 'video' ? 'active' : ''}
              onClick={() => setViewMode('video')}
            >
              ▶ 视频
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'outline'}
              className={viewMode === 'outline' ? 'active' : ''}
              onClick={() => {
                play(false)
                setFramingMode(false)
                setViewMode('outline')
              }}
            >
              ☰ 大纲
            </button>
          </div>
          <input
            type="text"
            className="video-title-inline"
            aria-label="工程标题"
            title="点击修改工程名称"
            maxLength={120}
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            onBlur={() => {
              const trimmed = titleInput.trim()
              if (!trimmed) {
                setTitleInput(p.title)
                return
              }
              if (trimmed !== p.title) update({ title: trimmed }, true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
              if (e.key === 'Escape') {
                setTitleInput(p.title)
                ;(e.currentTarget as HTMLInputElement).blur()
              }
            }}
          />
          <span className="video-tab-meta">
            {slice.label}
            {slice.label.includes(platformShortLabel(platform))
              ? ''
              : ` · ${platformShortLabel(platform)}`}{' '}
            · {ratio} · {totalSeconds}s ({scenes.length} 段)
          </span>
        </div>

        <div className="video-tab-header-right">
          <button
            type="button"
            className="video-save-btn"
            disabled={!dirty || disabled}
            onClick={() => void save()}
          >
            {busy ? '保存中…' : dirty ? '保存修改' : '✓ 已保存'}
          </button>
          <button
            type="button"
            className="primary"
            title={runtimeError || undefined}
            disabled={disabled || renderActive || !!runtimeError}
            onClick={() => setPreflightOpen(true)}
          >
            {running ? `导出 ${running.progress}%` : '导出'}
          </button>
        </div>
      </header>

      {runtimeError && <ExternalToolCard toolId="ffmpeg" onReady={runtime} />}
      {(error || message) && (
        <div className="video-banner" role="alert" onClick={() => info('')}>
          {error || message}
        </div>
      )}
      {missing.length > 0 && (
        <div className="video-banner" role="alert">
          有素材缺失，已保留剪辑和字幕。
          <button
            type="button"
            onClick={() => void material(assets.find((a) => missing.includes(a.id)))}
          >
            重新定位文件
          </button>
        </div>
      )}

      {/* 按需开启的剪辑删减说明条 */}
      {showDiffBar && options.summary && (
        <div className="video-diff-bar">
          <div>
            <strong>剪辑说明：</strong>
            <span>{options.summary}</span>
          </div>
          <button type="button" onClick={() => setShowDiffBar(false)}>
            收起 ×
          </button>
        </div>
      )}

      <main className="video-tab-body">
        {slice.id === CURRENT_VERSION_ID && (
          <StoryboardReview
            tasks={ledger?.tasks ?? []}
            active={isActiveTab}
            scenes={scenes}
            pick={(i) => {
              setViewMode('video')
              pickScene(i)
            }}
            retry={retry}
            dirty={dirty}
          />
        )}
        {viewMode === 'outline' ? (
          <VideoOutlineView
            project={p}
            versionLabel={slice.label}
            platform={platform}
            aspectRatio={ratio}
            scenes={scenes}
            assets={assets}
            outline={effectiveOutline}
            readings={options.readings ?? []}
            dirty={dirty}
            busy={disabled}
            save={() => save()}
            mutate={(recipe) =>
              mutate((prev) => {
                const scopedPrev = { ...prev, scenes: resolveVersionSlice(prev, versionId).scenes }
                const nextScoped = recipe(scopedPrev)
                const base = {
                  ...prev,
                  title: nextScoped.title,
                  assets: nextScoped.assets,
                  renderSettings: nextScoped.renderSettings,
                  brief: nextScoped.brief,
                }
                return patchVersionSlice(base, versionId, { scenes: nextScoped.scenes })
              })
            }
            onReplaceScenes={(title, nextScenes) => {
              const nextProject = patchVersionSlice({ ...p, title }, versionId, {
                scenes: nextScenes,
                settings: {
                  ...options,
                  selectedScene: 0,
                  outline: {
                    source: 'user-authored',
                    goal: effectiveOutline.goal,
                    chapters: nextScenes.map((s, idx) => ({
                      id: `ch-${s.id}`,
                      title: s.subtitle || s.visualDescription || `第 ${idx + 1} 幕`,
                      summary: s.narration || s.subtitle || '',
                      sceneIds: [s.id],
                    })),
                  },
                },
              })
              update(nextProject, false)
            }}
            onChangeOutline={(nextOutline) =>
              commitSlice({ settings: { ...options, outline: nextOutline } }, false)
            }
            onEditChapterText={(chapterId, primarySceneId, text) => {
              const nextOutline: VideoOutline = {
                ...effectiveOutline,
                source: 'user-authored',
                chapters: effectiveOutline.chapters.map((ch) =>
                  ch.id === chapterId ? { ...ch, summary: text } : ch,
                ),
              }
              const nextScenes = primarySceneId
                ? scenes.map((s) =>
                    s.id === primarySceneId
                      ? { ...s, narration: text, subtitle: text.slice(0, 120) }
                      : s,
                  )
                : scenes
              commitSlice(
                {
                  scenes: nextScenes,
                  settings: { ...options, outline: nextOutline },
                },
                false,
              )
            }}
            onUpdateScene={(sceneId, patch) => {
              const targetIdx = scenes.findIndex((s) => s.id === sceneId)
              if (targetIdx !== -1) editSceneAt(targetIdx, patch, false)
            }}
            onAddChapter={() => {
              const newSceneId = crypto.randomUUID()
              const newScene: MediaProjectScene = {
                id: newSceneId,
                order: scenes.length,
                durationSeconds: 5,
                clip: { start: 0, locked: false, focus: 0.5 },
                narration: '',
                subtitle: '',
                visualDescription: `第 ${effectiveOutline.chapters.length + 1} 幕`,
                searchTerms: [],
                generationPrompt: '',
                materialKind: 'unassigned',
                assetId: null,
              }
              const nextOutline: VideoOutline = {
                ...effectiveOutline,
                source: 'user-authored',
                chapters: [
                  ...effectiveOutline.chapters,
                  {
                    id: crypto.randomUUID(),
                    title: `第 ${effectiveOutline.chapters.length + 1} 幕 · 新章节`,
                    summary: '',
                    sceneIds: [newSceneId],
                  },
                ],
              }
              commitSlice(
                {
                  scenes: [...scenes, newScene],
                  settings: { ...options, outline: nextOutline },
                },
                false,
              )
            }}
            onRemoveChapter={(chapterId) => {
              const removeIdx = effectiveOutline.chapters.findIndex((ch) => ch.id === chapterId)
              if (removeIdx === -1 || effectiveOutline.chapters.length <= 1) return
              const removed = effectiveOutline.chapters[removeIdx]
              const nextChapters = effectiveOutline.chapters.filter((ch) => ch.id !== chapterId)
              const mergeIdx = Math.max(0, removeIdx - 1)
              if (removed.sceneIds?.length) {
                const target = nextChapters[mergeIdx]
                nextChapters[mergeIdx] = {
                  ...target,
                  sceneIds: [...new Set([...(target.sceneIds ?? []), ...removed.sceneIds])],
                }
              }
              commitSlice(
                {
                  settings: {
                    ...options,
                    outline: {
                      ...effectiveOutline,
                      source: 'user-authored',
                      chapters: nextChapters,
                    },
                  },
                },
                false,
              )
            }}
            onMoveChapter={(chapterIdx, delta) => {
              const target = chapterIdx + delta
              if (target < 0 || target >= effectiveOutline.chapters.length) return
              const movingA = effectiveOutline.chapters[chapterIdx]
              const movingB = effectiveOutline.chapters[target]
              const touchedIds = new Set([...(movingA.sceneIds ?? []), ...(movingB.sceneIds ?? [])])
              if (scenes.some((s) => touchedIds.has(s.id) && s.clip?.locked)) {
                info('所移动的章节包含已锁定片段，请先解锁后再调整顺序')
                return
              }
              const nextChapters = [...effectiveOutline.chapters]
              ;[nextChapters[chapterIdx], nextChapters[target]] = [
                nextChapters[target],
                nextChapters[chapterIdx],
              ]
              const byId = new Map(scenes.map((s) => [s.id, s]))
              const ordered: MediaProjectScene[] = []
              const used = new Set<string>()
              for (const ch of nextChapters) {
                for (const id of ch.sceneIds ?? []) {
                  const found = byId.get(id)
                  if (found && !used.has(id)) {
                    used.add(id)
                    ordered.push(found)
                  }
                }
              }
              for (const s of scenes) {
                if (!used.has(s.id)) ordered.push(s)
              }
              commitSlice(
                {
                  scenes: ordered.map((s, order) => ({ ...s, order })),
                  settings: {
                    ...options,
                    outline: {
                      ...effectiveOutline,
                      source: 'user-authored',
                      chapters: nextChapters,
                    },
                  },
                },
                false,
              )
            }}
            onPreviewScene={(sceneIdx) => {
              pickScene(sceneIdx)
              setViewMode('video')
            }}
            onJumpReading={(at) => {
              const matchIdx = scenes.findIndex(
                (s) => s.clip && at >= s.clip.start && at < s.clip.start + s.durationSeconds,
              )
              setViewMode('video')
              jump(at, matchIdx !== -1 ? matchIdx : undefined)
            }}
            onAskAgentOutline={() =>
              void askVideoAgent({
                root,
                directory,
                projectId: p.id,
                versionId: slice.id,
                versionLabel: slice.label,
                viewMode: 'outline',
                focusHint: `${effectiveOutline.chapters.length} 幕大纲`,
                intent:
                  `请帮我审阅并优化当前版本的大纲结构与每幕口播节奏，保留关键事实读数。当前章节：` +
                  effectiveOutline.chapters.map((ch, idx) => `${idx + 1}. ${ch.title}`).join(' / '),
              })
            }
            onImportAsset={(target) => material(undefined, target)}
            onVoiceover={voiceover}
            hasVoiceover={Boolean(p.renderSettings?.narrationAssetId)}
          />
        ) : (
          <div className="video-mode-layout">
            {/* 上方大视频舞台（极简纯净，占大部分高度） */}
            <div className="video-stage-area">
              {!asset ? (
                <div className="video-stage-empty">
                  <p>当前片段尚未绑定画面素材</p>
                  <div className="video-stage-empty-actions">
                    <button type="button" onClick={() => void material()}>
                      ＋ 从本地添加视频/图片
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setViewMode('outline')
                      }}
                    >
                      ☰ 切到大纲先编排主线
                    </button>
                  </div>
                </div>
              ) : offline ? (
                <div className="video-stage-empty">
                  <p>原素材文件缺失</p>
                  <button type="button" onClick={() => void material(asset)}>
                    重新关联原文件
                  </button>
                </div>
              ) : view?.error ? (
                <div className="video-stage-empty">{view.error}</div>
              ) : !view?.url ? (
                <div className="video-stage-empty">正在载入视频流…</div>
              ) : (
                <div
                  className={`video-frame ${
                    framingMode ? 'framing-native' : ratio === '9:16' ? 'portrait' : ''
                  }`}
                  style={
                    framingMode && nativeVideoAspect
                      ? { aspectRatio: String(nativeVideoAspect) }
                      : undefined
                  }
                >
                  {asset.kind === 'image' ? (
                    <img src={view.url} style={{ objectPosition: clip.focus * 100 + '% center' }} />
                  ) : (
                    <video
                      ref={video}
                      className={
                        options.frame && isPrimaryRecording && !framingMode && !compareOriginal
                          ? 'video-source'
                          : ''
                      }
                      src={view.url}
                      playsInline
                      style={{ objectPosition: clip.focus * 100 + '% center' }}
                      onLoadedMetadata={(e) => {
                        if (e.currentTarget.videoWidth > 0 && e.currentTarget.videoHeight > 0) {
                          setNativeVideoAspect(
                            e.currentTarget.videoWidth / e.currentTarget.videoHeight,
                          )
                        }
                        e.currentTarget.currentTime = pendingForScene()?.at ?? clip.start
                        pendingSeekRef.current = null
                        if (playing && isActiveTab) requestVideoPlay(e.currentTarget)
                        const realDuration = rounded(e.currentTarget.duration)
                        if (
                          asset?.kind === 'video' &&
                          Number.isFinite(realDuration) &&
                          realDuration >= 0.1 &&
                          !options.sourceSeconds &&
                          isPrimaryRecording
                        ) {
                          const isFreshPlaceholder =
                            scenes.length === 1 &&
                            scenes[0].assetId === asset.id &&
                            (scenes[0].clip?.start ?? 0) === 0 &&
                            Math.abs(scenes[0].durationSeconds - 5) < 0.05
                          const calibratedScenes = isFreshPlaceholder
                            ? [{ ...scenes[0], durationSeconds: realDuration }]
                            : scenes
                          const nextProject = patchVersionSlice(
                            {
                              ...p,
                              source: { ...p.source, path: asset.path },
                            },
                            versionId,
                            {
                              scenes: calibratedScenes,
                              settings: {
                                ...options,
                                kind: 'footage',
                                sourceSeconds: realDuration,
                              },
                            },
                          )
                          update(nextProject, true)
                        } else if (
                          asset?.kind === 'video' &&
                          scene &&
                          Number.isFinite(realDuration) &&
                          realDuration >= 0.1 &&
                          clip.start + scene.durationSeconds > realDuration + 0.05
                        ) {
                          const clamped = Math.max(0.1, rounded(realDuration - clip.start))
                          editScene(
                            {
                              durationSeconds: clamped,
                              clip: trimClip(clip, clip.start, clip.start + clamped),
                            },
                            true,
                          )
                        }
                      }}
                      onPlaying={(e) => {
                        const player = e.currentTarget
                        if (
                          !playing ||
                          !isActiveTab ||
                          player !== video.current ||
                          player.paused ||
                          player.error ||
                          player.readyState < 3
                        )
                          return
                        seek(player.currentTime)
                        setPlayingUrl(view.url)
                      }}
                      onWaiting={() => setPlayingUrl(undefined)}
                      onPause={() => setPlayingUrl(undefined)}
                      onEmptied={() => setPlayingUrl(undefined)}
                      onTimeUpdate={(e) => {
                        const time = e.currentTarget.currentTime
                        seek(time)
                        if (playing && scene && time >= clip.start + scene.durationSeconds) next()
                      }}
                      onEnded={() => {
                        setPlayingUrl(undefined)
                        if (playing) next()
                      }}
                      onError={() => {
                        setPlayingUrl(undefined)
                        play(false)
                        info('视频解码失败，请检查原文件或转码为 MP4')
                      }}
                    />
                  )}
                  {options.frame &&
                    isPrimaryRecording &&
                    !framingMode &&
                    !compareOriginal &&
                    asset.kind === 'video' && (
                      <ScreenPreview
                        video={video}
                        frame={options.frame}
                        portrait={ratio === '9:16'}
                        safe={false}
                      />
                    )}
                  {safe && ratio === '9:16' && !framingMode && (
                    <div className="video-safe">平台遮挡参考</div>
                  )}
                  {!isPrimaryRecording && asset.kind === 'video' && !framingMode && (
                    <div className="video-compare-badge">副素材原生构图</div>
                  )}
                  {compareOriginal && <div className="video-compare-badge">原片同帧对照</div>}
                  {framingMode && asset.kind === 'video' && (
                    <VideoCanvasFraming
                      frame={options.frame}
                      onChange={(frame) => commitSlice({ settings: { ...options, frame } }, false)}
                      onDone={() => {
                        setFramingMode(false)
                        void save()
                      }}
                    />
                  )}
                  {!framingMode && caption && (
                    <span
                      className={
                        options.frame && isPrimaryRecording && !compareOriginal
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
              )}
            </div>

            {/* 下方完整多轨时间轴（大纲章节 + V1 视频 + T1 字幕 + A1 原声/旁白波形 + A2 配乐波形） */}
            <VideoTimelineTracks
              scenes={scenes}
              assets={assets}
              chapters={effectiveOutline.chapters}
              selectedIndex={index}
              globalTime={globalTime}
              totalSeconds={totalSeconds}
              playing={playing}
              hasNarrationAudio={Boolean(voice)}
              hasBgm={hasBgm}
              bgmLabel={bgmLabel}
              bgmNotice={bgmNotice}
              bgmTarget={videoFileTarget(root, bgmAsset?.path ?? '', {
                label: '在 Finder 中显示配乐',
                disabledReason: !bgmAsset ? '无配乐文件' : bgmMissing ? '配乐文件缺失' : undefined,
              })}
              voiceMuted={voiceTrackMuted}
              bgmMuted={bgmTrackMuted}
              reviewCountForScene={(s) => review(s).length}
              onTogglePlay={togglePlayback}
              onSeekGlobal={seekGlobal}
              onSelectScene={pickScene}
              onToggleLock={() => editScene({ clip: { ...clip, locked: !clip.locked } }, true)}
              onSplit={split}
              canSplit={Boolean(
                scene &&
                !clip.locked &&
                cursor >= 0.1 &&
                cursor < scene.durationSeconds &&
                scenes.length < 100,
              )}
              onToggleClipAudio={() =>
                editScene({ clip: { ...clip, audioMuted: !clip.audioMuted } }, true)
              }
              onToggleVoiceTrackMute={() => {
                const nextMuted = !voiceTrackMuted
                setVoiceTrackMuted(nextMuted)
                commitSlice({ settings: { ...options, audioMuted: nextMuted } }, true)
              }}
              onToggleBgmTrackMute={() => {
                const nextMuted = !bgmTrackMuted
                setBgmTrackMuted(nextMuted)
                commitSlice({ settings: { ...options, bgmMuted: nextMuted } }, true)
              }}
              onOpenOutline={() => {
                play(false)
                setFramingMode(false)
                setViewMode('outline')
              }}
              onOpenInspector={() => setInspectorOpen((v) => !v)}
              inspectorOpen={inspectorOpen}
            />

            {/* 按需展开的当前片段紧凑精修条（默认收起，保持主界面零表单堆叠） */}
            {inspectorOpen && scene && (
              <section className="video-inspector-drawer" aria-label="当前片段精修">
                <div className="vid-head">
                  <strong>
                    第 {index + 1} 段精修 {clip.locked ? '· 🔒 已锁定' : ''}
                  </strong>
                  <div className="vid-head-actions">
                    <button
                      type="button"
                      disabled={clip.locked || index === 0 || scenes[index - 1]?.clip?.locked}
                      onClick={() => {
                        const nextScenes = [...scenes]
                        ;[nextScenes[index - 1], nextScenes[index]] = [
                          nextScenes[index],
                          nextScenes[index - 1],
                        ]
                        const ordered = nextScenes.map((s, order) => ({ ...s, order }))
                        const orderOf = new Map(ordered.map((s) => [s.id, s.order]))
                        const nextOutline = options.outline
                          ? {
                              ...options.outline,
                              chapters: [...options.outline.chapters].sort((a, b) => {
                                const minA = Math.min(
                                  ...(a.sceneIds?.map((id) => orderOf.get(id) ?? 999) ?? [999]),
                                )
                                const minB = Math.min(
                                  ...(b.sceneIds?.map((id) => orderOf.get(id) ?? 999) ?? [999]),
                                )
                                return minA - minB
                              }),
                            }
                          : undefined
                        commitSlice(
                          {
                            scenes: ordered,
                            settings: {
                              ...options,
                              selectedScene: index - 1,
                              ...(nextOutline ? { outline: nextOutline } : {}),
                            },
                          },
                          true,
                        )
                        setPreviewIndex(index - 1)
                      }}
                    >
                      ← 前移
                    </button>
                    <button
                      type="button"
                      disabled={
                        clip.locked || index >= scenes.length - 1 || scenes[index + 1]?.clip?.locked
                      }
                      onClick={() => {
                        const nextScenes = [...scenes]
                        ;[nextScenes[index + 1], nextScenes[index]] = [
                          nextScenes[index],
                          nextScenes[index + 1],
                        ]
                        const ordered = nextScenes.map((s, order) => ({ ...s, order }))
                        const orderOf = new Map(ordered.map((s) => [s.id, s.order]))
                        const nextOutline = options.outline
                          ? {
                              ...options.outline,
                              chapters: [...options.outline.chapters].sort((a, b) => {
                                const minA = Math.min(
                                  ...(a.sceneIds?.map((id) => orderOf.get(id) ?? 999) ?? [999]),
                                )
                                const minB = Math.min(
                                  ...(b.sceneIds?.map((id) => orderOf.get(id) ?? 999) ?? [999]),
                                )
                                return minA - minB
                              }),
                            }
                          : undefined
                        commitSlice(
                          {
                            scenes: ordered,
                            settings: {
                              ...options,
                              selectedScene: index + 1,
                              ...(nextOutline ? { outline: nextOutline } : {}),
                            },
                          },
                          true,
                        )
                        setPreviewIndex(index + 1)
                      }}
                    >
                      后移 →
                    </button>
                    <button
                      type="button"
                      disabled={clip.locked || scenes.length <= 1}
                      onClick={() => {
                        const nextScenes = scenes
                          .filter((s) => s.id !== scene.id)
                          .map((s, order) => ({ ...s, order }))
                        const nextIdx = Math.max(0, index - 1)
                        const nextOutline = options.outline
                          ? (() => {
                              const cleaned = options.outline.chapters
                                .map((ch) => ({
                                  ...ch,
                                  sceneIds: ch.sceneIds?.filter((id) => id !== scene.id),
                                }))
                                .filter((ch) => !ch.sceneIds || ch.sceneIds.length > 0)
                              return {
                                ...options.outline,
                                chapters: cleaned.length
                                  ? cleaned
                                  : [
                                      {
                                        id: crypto.randomUUID(),
                                        title: '第 1 幕',
                                        sceneIds: nextScenes.map((s) => s.id),
                                      },
                                    ],
                              }
                            })()
                          : undefined
                        setPreviewIndex(nextIdx)
                        commitSlice(
                          {
                            scenes: nextScenes,
                            settings: {
                              ...options,
                              selectedScene: nextIdx,
                              ...(nextOutline ? { outline: nextOutline } : {}),
                            },
                          },
                          true,
                        )
                      }}
                    >
                      移除片段
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void askVideoAgent({
                          root,
                          directory,
                          projectId: p.id,
                          versionId: slice.id,
                          versionLabel: slice.label,
                          viewMode: 'video',
                          focusHint: `第 ${index + 1} 段 (${globalTime}s)`,
                          intent: `请针对第 ${index + 1} 段（当前停在 ${globalTime}s）进行调整：`,
                        })
                      }
                    >
                      ✦ 让 Agent 改本段
                    </button>
                    <button type="button" onClick={() => setInspectorOpen(false)}>
                      收起 ×
                    </button>
                  </div>
                </div>

                {review(scene).length > 0 && (
                  <div className="vid-review-row">
                    <span>⚠ 检测到画面突变/切屏：</span>
                    {review(scene).map((t) => (
                      <button key={t} type="button" onClick={() => jump(t)}>
                        跳至原片 {t}s
                      </button>
                    ))}
                  </div>
                )}

                <fieldset className="video-fields" disabled={clip.locked}>
                  <label>
                    素材画面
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
                      <option value="">待补画面…</option>
                      {assets
                        .filter((a) => a.kind !== 'audio')
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.fileName}
                          </option>
                        ))}
                    </select>
                  </label>
                  {asset?.kind === 'video' && (
                    <label>
                      原片入点 (s)
                      <input
                        type="number"
                        min={0}
                        max={
                          asset.path === p.source.path && options.sourceSeconds
                            ? Math.max(0, rounded(options.sourceSeconds - 0.1))
                            : undefined
                        }
                        step={0.1}
                        value={clip.start}
                        onChange={(e) => {
                          const raw = Number(e.target.value)
                          if (!Number.isFinite(raw)) return
                          const limit =
                            asset.path === p.source.path ? options.sourceSeconds : undefined
                          const maxStart =
                            limit !== undefined ? Math.max(0, rounded(limit - 0.1)) : Infinity
                          const nextStart = Math.max(0, Math.min(maxStart, rounded(raw)))
                          const nextDuration =
                            limit !== undefined
                              ? Math.max(
                                  0.1,
                                  Math.min(scene.durationSeconds, rounded(limit - nextStart)),
                                )
                              : scene.durationSeconds
                          editScene({
                            durationSeconds: nextDuration,
                            clip: trimClip(clip, nextStart, nextStart + nextDuration),
                          })
                        }}
                      />
                    </label>
                  )}
                  <label>
                    时长 (s)
                    <input
                      type="number"
                      step={0.1}
                      min={0.1}
                      max={
                        asset?.path === p.source.path && options.sourceSeconds
                          ? Math.max(0.1, rounded(options.sourceSeconds - clip.start))
                          : undefined
                      }
                      value={scene.durationSeconds}
                      onChange={(e) => {
                        const raw = Number(e.target.value)
                        if (!Number.isFinite(raw)) return
                        const limit =
                          asset?.path === p.source.path && options.sourceSeconds
                            ? Math.max(0.1, rounded(options.sourceSeconds - clip.start))
                            : Infinity
                        const nextDuration = Math.max(0.1, Math.min(limit, rounded(raw)))
                        editScene({
                          durationSeconds: nextDuration,
                          clip: trimClip(clip, clip.start, clip.start + nextDuration),
                        })
                      }}
                    />
                  </label>
                  <label className="wide">
                    {cues.length ? '片段开头字幕' : '字幕'}
                    <input
                      placeholder="输入这一段的字幕"
                      value={scene.subtitle}
                      onChange={(e) => editScene({ subtitle: e.target.value })}
                    />
                  </label>
                </fieldset>

                <div className="vid-cues-box">
                  <Evidence
                    cues={cues}
                    locked={clip.locked}
                    seek={jump}
                    change={(nextCues) => editScene({ clip: { ...clip, cues: nextCues } })}
                  />
                  <button
                    type="button"
                    disabled={
                      clip.locked ||
                      cues.length >= 30 ||
                      cursor >= scene.durationSeconds ||
                      cues.some((c) => c.at === rounded(playhead))
                    }
                    onClick={() => {
                      const maxAt = Math.max(
                        clip.start,
                        rounded(clip.start + scene.durationSeconds - 0.1),
                      )
                      const safeAt = Math.max(clip.start, Math.min(maxAt, rounded(playhead)))
                      if (cues.some((c) => c.at === safeAt)) return
                      editScene({
                        clip: {
                          ...clip,
                          cues: [
                            ...cues,
                            {
                              at: safeAt,
                              text: '新字幕',
                              region: '画面' as const,
                              checked: false,
                            },
                          ].sort((a, b) => a.at - b.at),
                        },
                      })
                    }}
                  >
                    ＋ 在当前时间点添加证据字幕
                  </button>
                </div>

                {voice && speech?.url && (
                  <div className="vid-audio-preview">
                    <span>本地旁白试听</span>
                    <audio
                      ref={audition}
                      aria-label="旁白试听"
                      controls
                      preload="metadata"
                      src={speech.url}
                    />
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </main>

      <VideoExportPreflight
        open={preflightOpen}
        versionLabel={slice.label}
        platform={platform}
        aspectRatio={ratio}
        mutedCopy={options.mutedCopy}
        coverAt={options.coverAt}
        scenes={scenes}
        warnings={warnings}
        reviewTimesCount={totalReviewTimes}
        unassignedCount={unassignedCount}
        disabled={disabled || renderActive || !!runtimeError}
        onJumpCue={(sceneIdx, at) => {
          setViewMode('video')
          jump(at, sceneIdx)
        }}
        onMarkCueChecked={(sceneIdx, cueIdx) => {
          const targetScene = scenes[sceneIdx]
          if (!targetScene?.clip?.cues) return
          const nextCues = targetScene.clip.cues.map((c, idx) =>
            idx === cueIdx ? { ...c, checked: !c.checked } : c,
          )
          editSceneAt(sceneIdx, { clip: { ...targetScene.clip, cues: nextCues } }, true)
        }}
        onClose={() => setPreflightOpen(false)}
        onConfirm={() => void exportPackage()}
      />

      {showDirectory && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal()
          }}
          onClose={() => setShowDirectory(false)}
        >
          <h3>{shortPath(root, directory)}</h3>
          <p>video-project.json · 修订 {p.revision}</p>
          <p>素材/（已归档 {assets.filter((a) => a.storage !== 'reference').length} 项）</p>
          <p>
            成片/ ·{' '}
            {ledgerIssue || `已导出 ${tasks.filter((t) => t.status === 'succeeded').length} 个文件`}
          </p>
          <div className="video-controls">
            <button type="button" onClick={() => void window.cclinkStudio.fs.openPath(directory)}>
              在 Finder 中打开
            </button>
            <button type="button" onClick={() => setShowDirectory(false)}>
              关闭
            </button>
          </div>
        </dialog>
      )}
    </div>
  )
}
