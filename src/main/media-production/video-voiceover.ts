import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MediaProjectOperationResult } from '../../shared/media-production/media-project-types'
import type { MediaProjectService } from './media-project-service'
import type { MediaAssetService } from './media-asset-service'
import { trimClip, type VideoVoiceInput } from '../../shared/media-production/video-creation'
import {
  patchVersionSlice,
  resolveVersionSlice,
} from '../../shared/media-production/video-versions'

export type VideoVoiceFactory = () => Promise<{
  speak: (text: string) => Promise<Buffer[]>
  dispose: () => void
}>
// Kokoro's utility process returns single-channel signed PCM16 at 24 kHz in a WAV container.
export async function assembleVoice(texts: string[], speak: (text: string) => Promise<Buffer[]>) {
  const chunks: Buffer[] = []
  const durations: number[] = []
  let header: Buffer | undefined
  let bytes = 0
  for (const text of texts) {
    const before = bytes
    for (const part of await speak(text)) {
      if (
        part.length <= 44 ||
        part.toString('ascii', 0, 4) !== 'RIFF' ||
        part.readUInt32LE(24) !== 24000 ||
        part.readUInt16LE(22) !== 1 ||
        part.readUInt16LE(34) !== 16
      )
        throw Error('旁白音频格式无效')
      header ??= Buffer.from(part.subarray(0, 44))
      chunks.push(part.subarray(44))
      bytes += part.length - 44
      if (bytes > 96 * 1024 * 1024) throw Error('旁白过长，请拆分稿件')
    }
    if (bytes === before) throw Error('口播段落不能为空')
    const tenths = Math.ceil((bytes - before) / 4800) + 2
    const silence = tenths * 4800 - (bytes - before)
    chunks.push(Buffer.alloc(silence))
    bytes += silence
    durations.push(tenths / 10)
  }
  if (!header) throw Error('请先填写口播')
  header.writeUInt32LE(bytes + 36, 4)
  header.writeUInt32LE(bytes, 40)
  return { wav: Buffer.concat([header, ...chunks]), durations }
}

export async function createVoiceover(
  projects: MediaProjectService,
  assets: MediaAssetService,
  input: VideoVoiceInput,
  factory: VideoVoiceFactory,
): Promise<MediaProjectOperationResult> {
  const { workspacePath, projectId, expectedRevision, versionId } = input
  const current = await projects.get(workspacePath, projectId)
  if (!current.success) return current
  const project = current.project
  if (project.revision !== expectedRevision || !project.video) throw Error('请重新打开最新视频工程')
  const slice = resolveVersionSlice(project, versionId)
  const texts = slice.scenes.map((s) => s.narration.trim())
  if (texts.some((t) => !t) || texts.join('').length > 12000)
    throw Error('请补全口播，全文不超过 12000 字')
  if (slice.scenes.some((s) => s.clip?.locked)) throw Error('配音会对齐片段时长，请先解锁')
  const engine = await factory()
  try {
    const { wav, durations } = await assembleVoice(texts, engine.speak)
    const dir = await mkdtemp(join(tmpdir(), 'studio-video-voice-'))
    try {
      const sourcePath = join(dir, '口播-v' + project.revision + '.wav')
      await writeFile(sourcePath, wav, { mode: 0o600 })
      const result = await assets.importAsset({
        workspacePath,
        projectId,
        sourcePath,
        storage: 'archive',
      })
      if (!result.success) return result
      const audio = result.asset
      const withPatchedSlice = patchVersionSlice(project, versionId, {
        scenes: slice.scenes.map((s, i) => ({
          ...s,
          durationSeconds: durations[i],
          ...(s.clip ? { clip: trimClip(s.clip, s.clip.start, s.clip.start + durations[i]) } : {}),
        })),
        settings: { ...slice.settings, audioMuted: false },
      })
      return projects.save({
        workspacePath,
        expectedRevision,
        project: {
          ...withPatchedSlice,
          versions: [
            ...(withPatchedSlice.versions ?? []),
            {
              id: randomUUID(),
              label: '配音前 · v' + project.revision,
              platform: slice.platform,
              aspectRatio: slice.aspectRatio,
              createdAt: Date.now(),
              scenes: slice.scenes,
              settings: slice.settings,
            },
          ].slice(-20),
          assets: [...(project.assets ?? []).filter((a) => a.id !== audio.id), audio],
          renderSettings: { ...project.renderSettings!, narrationAssetId: audio.id },
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  } finally {
    engine.dispose()
  }
}
