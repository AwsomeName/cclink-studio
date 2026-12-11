import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CodexHostStepConversion } from '../codexhost/codexhost-remote-provider'
import type { CadConversionService } from './cad-conversion-service'

/**
 * Converts the bytes of a remote STEP file to STL with this machine's CAD backend.
 * The bytes go to a private temp file only for the conversion; the CAD cache (keyed by content
 * hash) keeps the STL, so reopening the same remote file is fast.
 */
export async function convertRemoteStep(
  service: CadConversionService | null,
  bytes: Buffer,
  fileName: string,
  root = join(app.getPath('userData'), 'cad-remote-input'),
): Promise<CodexHostStepConversion> {
  if (!service) return { ok: false, message: 'CAD 转换未加载' }
  const dir = join(root, randomUUID())
  // Keep only a safe extension; the remote name never becomes a path component.
  const extension = /\.stp$/iu.test(fileName) ? '.stp' : '.step'
  const inputPath = join(dir, `source${extension}`)
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(inputPath, bytes, { mode: 0o600 })
    const result = await service.convertModel({ inputPath, targetFormat: 'stl' })
    if (!result.success || !result.previewPath)
      return { ok: false, message: result.error?.message ?? 'STEP 转换失败' }
    return { ok: true, stl: await readFile(result.previewPath), cached: Boolean(result.cached) }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
