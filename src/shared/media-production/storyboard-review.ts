import type { MediaProject, MediaProjectScene } from './media-project-types'
export type StoryReview = {
  digest?: string
  changes: SceneChange[]
  runId: string
  revision: number
  manual: boolean
}
export interface SceneChange {
  sceneId: string
  index: number
  title: string
  parts: string[]
}

export function sceneTitle(scene: MediaProjectScene, index: number): string {
  const text = (scene.subtitle || scene.visualDescription || scene.narration).trim()
  return text ? text.slice(0, 14) : `镜头 ${index + 1}`
}

function clipSettings({ clip }: MediaProjectScene) {
  return clip ? JSON.stringify({ ...clip, cues: clip.cues ?? [] }) : undefined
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
      if (previous.narration !== scene.narration)
        parts.push(`口播「${previous.narration}」→「${scene.narration}」`)
      if (previous.visualDescription !== scene.visualDescription)
        parts.push(`画面说明「${previous.visualDescription}」→「${scene.visualDescription}」`)
      if ((previous.assetId ?? null) !== (scene.assetId ?? null))
        parts.push(
          `素材 ${before.assets?.find((a) => a.id === previous.assetId)?.fileName ?? previous.assetId ?? '无'} → ${now.assets?.find((a) => a.id === scene.assetId)?.fileName ?? scene.assetId ?? '无'}`,
        )
      if (previous.order !== scene.order)
        parts.push(`顺序 ${previous.order + 1} → ${scene.order + 1}`)
      if ((previous.clip?.start ?? 0) !== (scene.clip?.start ?? 0))
        parts.push(`片段入点 ${previous.clip?.start ?? 0} → ${scene.clip?.start ?? 0} 秒`)
      else if (clipSettings(previous) !== clipSettings(scene)) parts.push('剪辑设置已调整')
    }
    if (parts.length)
      changes.push({ sceneId: scene.id, index, title: sceneTitle(scene, index), parts })
  })
  before.scenes.forEach((scene, index) => {
    if (!now.scenes.some((s) => s.id === scene.id))
      changes.push({ sceneId: scene.id, index, title: sceneTitle(scene, index), parts: ['已删除'] })
  })
  return changes
}
