import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { copyFile, mkdtemp, open, rename, rm } from 'node:fs/promises'
import type { BrowserDownloadStore } from './browser-download-store'
import type {
  SaveImageRequest,
  ImageSaveErrorCode,
  ImageSaveResult,
} from '../../shared/ipc/browser'
import { directoryIssue } from './download-location'
import { detectImageMime, imageFilename } from './browser-image-file'

const limit = 50 * 1024 * 1024
class ImageSaveError extends Error {
  constructor(
    readonly code: ImageSaveErrorCode,
    message: string,
  ) {
    super(message)
  }
}
interface SaveImageEnvironment {
  fetch: (signal: AbortSignal) => Promise<Response>
  choosePath: (filename: string) => Promise<string | undefined>
}

async function publishImage(
  staged: string,
  folder: string,
  filename: string,
  reserve: (path: string) => boolean,
): Promise<string> {
  const ext = extname(filename)
  const stem = basename(filename, ext)
  for (let index = 0; ; index++) {
    const path = join(folder, index ? stem + '-' + index + ext : filename)
    if (!reserve(path)) continue
    try {
      await copyFile(staged, path, constants.COPYFILE_EXCL)
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export async function saveBrowserImage(
  store: BrowserDownloadStore,
  request: SaveImageRequest,
  env: SaveImageEnvironment,
): Promise<ImageSaveResult> {
  const id = randomUUID()
  const controller = new AbortController()
  const started = Date.now()
  await store.load()
  store.beginImage(id, request)
  const release = store.attachCancelHandle(id, () =>
    controller.abort(new ImageSaveError('cancelled', '已取消图片保存')),
  )
  store.updateProgress(id, 0, 0)
  const timer = setTimeout(
    () => controller.abort(new ImageSaveError('timeout', '图片下载超时，请重试')),
    30000,
  )
  let staging: string | undefined
  let byteLength = 0
  let ask = false
  let targetPlan: ReturnType<BrowserDownloadStore['resolveUserTarget']> | undefined
  let filesystem = false
  let detectedMime: string | undefined
  let errorCode: ImageSaveErrorCode | undefined
  try {
    const response = await env.fetch(controller.signal)
    controller.signal.throwIfAborted()
    if (response.status === 401 || response.status === 403)
      throw new ImageSaveError(
        'referer_or_auth_blocked',
        '该网站限制直接保存，请在浏览器打开图片后右键保存',
      )
    if (!response.ok)
      throw new ImageSaveError('network', '图片下载失败（HTTP ' + response.status + '）')
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    const notImage = () =>
      new ImageSaveError('not_image', '链接返回的内容不是有效图片，可能是网页、登录页或已过期')
    if (type && !type.startsWith('image/') && type !== 'application/octet-stream') throw notImage()
    const total = Number(response.headers.get('content-length')) || 0
    const tooLarge = () => new ImageSaveError('too_large', '图片超过 50 MB，已停止保存')
    if (total > limit) throw tooLarge()
    if (!response.body) throw notImage()
    filesystem = true
    staging = await mkdtemp(join(tmpdir(), '.cclink-image-'))
    const staged = join(staging, 'image')
    const file = await open(staged, 'wx', 0o600)
    let header = Buffer.alloc(0)
    try {
      const reader = response.body.getReader()
      for (;;) {
        filesystem = false
        const { done, value } = await reader.read()
        controller.signal.throwIfAborted()
        if (done) break
        timer.refresh()
        byteLength += value.length
        if (byteLength > limit) throw tooLarge()
        if (header.length < 4096) {
          header = Buffer.concat([header, value.subarray(0, 4096 - header.length)])
          if (header.length === 4096 && !detectImageMime(header)) throw notImage()
        }
        filesystem = true
        await file.writeFile(value)
        store.updateProgress(id, byteLength, total)
      }
    } finally {
      await file.close()
    }
    clearTimeout(timer)
    const mime = detectImageMime(header)
    const declared =
      type === 'image/jpg' || type === 'image/pjpeg'
        ? 'image/jpeg'
        : type === 'image/x-ms-bmp'
          ? 'image/bmp'
          : type
    if (
      !mime ||
      (declared?.startsWith('image/') && declared !== mime) ||
      (mime === 'image/svg+xml' && declared !== mime)
    )
      throw notImage()
    detectedMime = mime
    const name = imageFilename(
      request.sourceUrl,
      response.headers.get('content-disposition'),
      request.suggestedTitle,
      mime,
    )
    let target: string
    filesystem = true
    let plan = store.resolveUserTarget(request.destination === 'save-as')
    ask = plan.action === 'ask'
    if (!ask) {
      const reserve = (path: string): boolean => {
        controller.signal.throwIfAborted()
        return store.reserveImagePath(id, path)
      }
      try {
        target = await publishImage(staged, plan.directory, name, reserve)
      } catch (error) {
        if (plan.action !== 'custom' || controller.signal.aborted) throw error
        plan = store.fallbackTarget(error, plan.directory)
        target = await publishImage(staged, plan.directory, name, reserve)
      }
      store.setFallbackReason(id, plan.fallbackReason)
    } else {
      const selected = await env.choosePath(join(plan.directory, name))
      controller.signal.throwIfAborted()
      if (!selected) throw new ImageSaveError('cancelled', '已取消图片另存为')
      if (extname(selected).toLowerCase().replace('.jpeg', '.jpg') !== extname(name))
        throw new ImageSaveError('filesystem', '请保留图片的真实扩展名 ' + extname(name))
      const targetStage = await mkdtemp(join(dirname(selected), '.cclink-image-'))
      try {
        const temp = join(targetStage, 'image')
        await copyFile(staged, temp)
        controller.signal.throwIfAborted()
        await rename(temp, selected)
      } finally {
        await cleanStaging(targetStage, id)
      }
      target = selected
      await store.rememberDirectory(selected)
    }
    targetPlan = plan
    return { success: true, download: store.completeDownload(id, target) }
  } catch (cause) {
    const failure = controller.signal.aborted ? controller.signal.reason : cause
    const error =
      failure instanceof ImageSaveError
        ? failure
        : new ImageSaveError(
            filesystem ? 'filesystem' : 'network',
            filesystem
              ? directoryIssue(failure).message
              : '图片下载失败，请检查网络或在浏览器打开后右键保存',
          )
    errorCode = error.code
    if (ask && request.destination === 'downloads' && error.code === 'cancelled')
      store.dismissDownload(id)
    else
      store.failDownload(id, error, error.code === 'cancelled' ? 'cancelled' : 'failed', error.code)
    return { success: false, errorCode: error.code, errorMessage: error.message }
  } finally {
    clearTimeout(timer)
    controller.abort()
    release()
    if (staging) await cleanStaging(staging, id)
    console.info('[BrowserImage] save', {
      downloadId: id,
      sourceKind: request.sourceTabId ? 'browser-native' : 'message-card',

      effectiveAction: targetPlan?.fallbackReason ? 'fallback_to_system' : targetPlan?.action,
      fallbackReason: targetPlan?.fallbackReason?.code,
      detectedMime,
      byteLength,
      errorCode,
      elapsedMs: Date.now() - started,
    })
  }
}

async function cleanStaging(directory: string, downloadId: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true })
  } catch (error) {
    console.warn('[BrowserImage] 临时文件清理失败', {
      downloadId,
      code: (error as NodeJS.ErrnoException).code,
    })
  }
}
