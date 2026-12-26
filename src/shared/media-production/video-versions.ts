import type {
  MediaAspectRatio,
  MediaProject,
  MediaProjectPlatform,
  MediaProjectScene,
  MediaProjectVersion,
} from './media-project-types'
import { platformAspectRatio, type VideoSettings } from './video-creation'

export const CURRENT_VERSION_ID = 'current'

export const VIDEO_PLATFORMS: readonly {
  id: MediaProjectPlatform
  label: string
  shortLabel: string
  aspectRatio: MediaAspectRatio
}[] = [
  { id: 'bilibili', label: 'B站 16:9', shortLabel: 'B站横屏', aspectRatio: '16:9' },
  { id: 'douyin', label: '抖音 9:16', shortLabel: '抖音竖屏', aspectRatio: '9:16' },
  { id: 'wechat-video', label: '视频号 9:16', shortLabel: '视频号竖屏', aspectRatio: '9:16' },
] as const

export function platformShortLabel(platform: MediaProjectPlatform): string {
  return (
    VIDEO_PLATFORMS.find((item) => item.id === platform)?.shortLabel ??
    (platform === 'xiaohongshu' ? '小红书竖屏' : platform === 'web' ? '官网横屏' : '视频版')
  )
}

export interface VideoVersionItem {
  id: string
  label: string
  platform: MediaProjectPlatform
  aspectRatio: MediaAspectRatio
  scenes: MediaProjectScene[]
  settings: VideoSettings
  isCurrent: boolean
  durationSeconds: number
  createdAt?: number
}

export function totalScenesDuration(scenes: readonly MediaProjectScene[]): number {
  return Math.round(scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0) * 10) / 10
}

export function defaultVideoSettings(project: MediaProject): VideoSettings {
  if (project.video) return project.video
  return {
    kind: 'outline',
    platforms: [project.brief.platform],
    mutedCopy: false,
    selectedScene: 0,
    stage: 'edit',
    viewMode: 'video',
  }
}

export function versionIdForIndex(version: MediaProjectVersion, index: number): string {
  return version.id || `legacy-v-${index}`
}

export function listProjectVersions(project: MediaProject): VideoVersionItem[] {
  const headSettings = defaultVideoSettings(project)
  const headPlatform = headSettings.platforms[0] ?? project.brief.platform
  const headAspect = project.brief.aspectRatio ?? platformAspectRatio(headPlatform)
  const headLabel =
    headSettings.activeVersionId && headSettings.activeVersionId.startsWith('label:')
      ? headSettings.activeVersionId.slice('label:'.length)
      : `当前 · ${platformShortLabel(headPlatform)}`

  const items: VideoVersionItem[] = [
    {
      id: CURRENT_VERSION_ID,
      label: headLabel,
      platform: headPlatform,
      aspectRatio: headAspect,
      scenes: project.scenes,
      settings: headSettings,
      isCurrent: true,
      durationSeconds: totalScenesDuration(project.scenes),
      createdAt: project.updatedAt,
    },
  ]

  const history = project.versions ?? []
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index]
    const entrySettings = entry.settings ?? headSettings
    const platform = entry.platform ?? entrySettings.platforms[0] ?? headPlatform
    const aspectRatio = entry.aspectRatio ?? platformAspectRatio(platform)
    items.push({
      id: versionIdForIndex(entry, index),
      label: entry.label,
      platform,
      aspectRatio,
      scenes: entry.scenes,
      settings: entrySettings,
      isCurrent: false,
      durationSeconds: totalScenesDuration(entry.scenes),
      createdAt: entry.createdAt,
    })
  }
  return items
}

export function resolveVersionSlice(project: MediaProject, versionId?: string): VideoVersionItem {
  const versions = listProjectVersions(project)
  if (!versionId || versionId === CURRENT_VERSION_ID) return versions[0]
  return versions.find((item) => item.id === versionId) ?? versions[0]
}

export function patchVersionSlice(
  project: MediaProject,
  versionId: string | undefined,
  patch: {
    scenes?: MediaProjectScene[]
    settings?: VideoSettings
    platform?: MediaProjectPlatform
    aspectRatio?: MediaAspectRatio
    label?: string
  },
): MediaProject {
  const targetId = versionId || CURRENT_VERSION_ID
  if (targetId === CURRENT_VERSION_ID) {
    const nextSettings = patch.settings ?? defaultVideoSettings(project)
    const nextPlatform = patch.platform ?? nextSettings.platforms[0] ?? project.brief.platform
    const nextAspect = patch.aspectRatio ?? platformAspectRatio(nextPlatform)
    const nextScenes = patch.scenes ?? project.scenes
    return {
      ...project,
      scenes: nextScenes,
      video: {
        ...nextSettings,
        platforms: [nextPlatform],
        ...(patch.label ? { activeVersionId: `label:${patch.label}` } : {}),
      },
      brief: {
        ...project.brief,
        platform: nextPlatform,
        aspectRatio: nextAspect,
        targetDurationSeconds: Math.max(0.1, totalScenesDuration(nextScenes)),
      },
    }
  }

  const history = [...(project.versions ?? [])]
  const index = history.findIndex((entry, idx) => versionIdForIndex(entry, idx) === targetId)
  if (index === -1) return patchVersionSlice(project, CURRENT_VERSION_ID, patch)

  const existing = history[index]
  const baseSettings = existing.settings ?? defaultVideoSettings(project)
  const nextSettings = patch.settings ?? baseSettings
  const nextPlatform =
    patch.platform ?? existing.platform ?? nextSettings.platforms[0] ?? project.brief.platform
  const nextAspect = patch.aspectRatio ?? platformAspectRatio(nextPlatform)
  history[index] = {
    ...existing,
    id: existing.id || targetId,
    label: patch.label ?? existing.label,
    platform: nextPlatform,
    aspectRatio: nextAspect,
    scenes: patch.scenes ?? existing.scenes,
    settings: { ...nextSettings, platforms: [nextPlatform] },
  }
  return {
    ...project,
    versions: history,
  }
}

export function deriveNewVersion(
  project: MediaProject,
  options: {
    fromVersionId?: string
    platform?: MediaProjectPlatform
    label?: string
    id: string
    now?: number
  },
): { project: MediaProject; version: VideoVersionItem } {
  const base = resolveVersionSlice(project, options.fromVersionId)
  const platform = options.platform ?? base.platform
  const aspectRatio = platformAspectRatio(platform)
  const existingLabels = new Set(listProjectVersions(project).map((v) => v.label))
  let count = (project.versions?.length ?? 0) + 2
  let label = options.label?.trim() || `v${count} · ${platformShortLabel(platform)}`
  while (!options.label?.trim() && existingLabels.has(label)) {
    count += 1
    label = `v${count} · ${platformShortLabel(platform)}`
  }
  const clonedScenes = base.scenes.map((scene, order) => ({
    ...scene,
    order,
    clip: scene.clip
      ? {
          ...scene.clip,
          cues: scene.clip.cues ? scene.clip.cues.map((c) => ({ ...c })) : undefined,
        }
      : undefined,
  }))
  const nextSettings: VideoSettings = {
    ...base.settings,
    platforms: [platform],
    selectedScene: 0,
    stage: 'edit',
  }
  const entry: MediaProjectVersion = {
    id: options.id,
    label,
    platform,
    aspectRatio,
    scenes: clonedScenes,
    settings: nextSettings,
    createdAt: options.now ?? Date.now(),
  }
  const nextProject: MediaProject = {
    ...project,
    video: defaultVideoSettings(project),
    versions: [...(project.versions ?? []), entry].slice(-20),
  }
  return {
    project: nextProject,
    version: resolveVersionSlice(nextProject, options.id),
  }
}

export function deleteProjectVersion(
  project: MediaProject,
  versionId: string,
): { project: MediaProject; fallbackVersionId: string; promotedVersionId?: string } | null {
  const history = [...(project.versions ?? [])]
  if (!history.length) return null

  if (versionId === CURRENT_VERSION_ID) {
    const promotedIndex = history.length - 1
    const promoted = history.pop()!
    const promotedVersionId = versionIdForIndex(promoted, promotedIndex)
    const nextPlatform =
      promoted.platform ?? promoted.settings?.platforms[0] ?? project.brief.platform
    const nextAspect = promoted.aspectRatio ?? platformAspectRatio(nextPlatform)
    const nextSettings: VideoSettings = {
      ...(promoted.settings ?? defaultVideoSettings(project)),
      platforms: [nextPlatform],
      activeVersionId: `label:${promoted.label}`,
    }
    return {
      project: {
        ...project,
        scenes: promoted.scenes,
        video: nextSettings,
        brief: {
          ...project.brief,
          platform: nextPlatform,
          aspectRatio: nextAspect,
          targetDurationSeconds: Math.max(0.1, totalScenesDuration(promoted.scenes)),
        },
        versions: history,
      },
      fallbackVersionId: CURRENT_VERSION_ID,
      promotedVersionId,
    }
  }

  const index = history.findIndex((entry, idx) => versionIdForIndex(entry, idx) === versionId)
  if (index === -1) return null
  history.splice(index, 1)
  return {
    project: {
      ...project,
      versions: history,
    },
    fallbackVersionId: CURRENT_VERSION_ID,
  }
}

export function activateVersionForExport(project: MediaProject, versionId?: string): MediaProject {
  if (!versionId || versionId === CURRENT_VERSION_ID) return project
  const slice = resolveVersionSlice(project, versionId)
  if (slice.isCurrent) return project
  return {
    ...project,
    scenes: slice.scenes,
    video: { ...slice.settings, platforms: [slice.platform] },
    brief: {
      ...project.brief,
      platform: slice.platform,
      aspectRatio: slice.aspectRatio,
      targetDurationSeconds: Math.max(0.1, slice.durationSeconds),
    },
  }
}
