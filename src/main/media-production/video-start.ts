import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, stat } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { isVideoFileExtension } from '../../shared/file-types'
import { parseProjectFolder } from '../../shared/media-production/media-project-schema'
import { nextVideoFolder, type VideoStart } from '../../shared/media-production/video-creation'
import type { MediaProjectScene } from '../../shared/media-production/media-project-types'
import { MAX_DEPTH, SKIPPED, VIDEO_PROJECT_FILE, visibleLocation } from './media-project-location'

async function inspect(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

// Match the locator's scan boundaries. Never follow an existing link, even for a missing child.
export async function checkVideoParent(root: string, parent: string) {
  const parts = parseProjectFolder(parent).split('/')
  if (parts.length >= MAX_DEPTH || parts.some((part) => SKIPPED.has(part)))
    throw new Error('保存位置不在工程扫描范围内，请选择更浅的项目子目录')
  let current = root
  for (const part of parts) {
    if (await inspect(join(current, VIDEO_PROJECT_FILE)))
      throw new Error('不能在已有视频工程内新建工程')
    current = join(current, part)
    const entry = await inspect(current)
    if (entry && !entry.isDirectory())
      throw new Error('保存位置中包含文件或符号链接，请选择项目内的普通文件夹')
  }
  if (await inspect(join(current, VIDEO_PROJECT_FILE)))
    throw new Error('不能在已有视频工程内新建工程')
  return current
}

export async function reserveVideoFolder(workspace: string, input: VideoStart) {
  const root = await realpath(workspace)
  const parent = await checkVideoParent(root, input.parent)
  await mkdir(parent, { recursive: true })
  if ((await realpath(parent)) !== parent) throw new Error('保存位置已更改，请重新选择')
  const entries = new Set(
    (await readdir(parent)).map((name) => join(parent, name).normalize().toLowerCase()),
  )
  const path = nextVideoFolder(
    parent,
    input.title,
    (key) =>
      entries.has(resolve(key).normalize().toLowerCase()) || SKIPPED.has(relative(parent, key)),
  )
  await mkdir(path)
  return visibleLocation(join(workspace, relative(root, path)))
}

// Read duration from the selected local stream. No guessed length or looped placeholder video.
export async function recordingExecutable(studioExecutable?: string) {
  for (const exe of [
    process.env.CCLINK_FFMPEG_PATH,
    studioExecutable,
    'ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg',
    '/usr/local/opt/ffmpeg-full/bin/ffmpeg',
  ]) {
    if (
      exe &&
      (await new Promise<boolean>((ok) =>
        execFile(exe, ['-version'], { timeout: 5000 }, (err) => ok(!err)),
      ))
    )
      return exe
  }
  throw Error('请在组件管理中安装 FFmpeg')
}
export async function footageDuration(path: string, studioExecutable?: string) {
  const source = await realpath(path)
  if (!isVideoFileExtension(extname(source).toLowerCase()) || !(await stat(source)).isFile())
    throw new Error('请选择可读取的视频文件')
  const exe = await recordingExecutable(studioExecutable)
  const report = await new Promise<string | null>((resolveReport) => {
    execFile(
      exe,
      ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file', '-i', source],
      { timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, _out, stderr) => {
        resolveReport(err?.code === 'ENOENT' ? null : stderr)
      },
    )
  })
  if (report === null) throw Error('FFmpeg 不可用')
  const duration = report.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
  if (!duration || !report.includes('Video:'))
    throw new Error('无法读取视频画面或时长，请检查原文件')
  const seconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])
  if (!(seconds >= 0.1 && seconds <= 86400)) throw new Error('视频时长须在 0.1 秒至 24 小时之间')
  return Math.round(seconds * 10) / 10
}

export function initialShots(
  input: VideoStart,
  duration: number,
  assetId?: string,
): MediaProjectScene[] {
  const sections =
    input.start.kind === 'outline'
      ? input.start.sections
      : input.start.kind === 'empty'
        ? ['']
        : ['']
  return sections.map((text, order) => ({
    id: randomUUID(),
    order,
    durationSeconds: assetId
      ? duration
      : input.start.kind === 'empty'
        ? 5
        : Math.max(1, Math.ceil(text.length / 4)),
    clip: { start: 0, locked: false, focus: 0.5 },
    narration: text,
    subtitle: text,
    visualDescription: text || input.title,
    searchTerms: [],
    generationPrompt: '',
    materialKind: assetId ? 'workspace' : 'unassigned',
    assetId: assetId ?? null,
  }))
}
