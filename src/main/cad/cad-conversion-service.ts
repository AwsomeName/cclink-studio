import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AppSettings } from '../settings/types'
import { detectFreeCad } from './freecad-detector'
import {
  convertStepWithOpenCascade,
  detectOpenCascade,
  type OcctRuntimeResource,
} from './occt-converter'
import type {
  CadBackendStatus,
  CadCacheStatus,
  CadConvertRequest,
  CadConvertResult,
  CadConversionError,
  CadDiagnostic,
  CadInspectModelResult,
  CadModelBounds,
  CadModelMetadata,
  CadModelSupport,
  CadPreviewPayload,
  CadPreviewFormat,
} from '../../shared/ipc/cad'

const execFileAsync = promisify(execFile)
const DEFAULT_CONVERSION_TIMEOUT_MS = 120_000
const SUPPORTED_SOURCE_EXTENSIONS = new Set(['.step', '.stp'])
const NATIVE_MODEL_EXTENSIONS = new Set(['.stl', '.3mf', '.glb', '.gltf', '.fbx'])
const MESH_SOURCE_EXTENSIONS = new Set(['.stl', '.3mf', '.glb', '.gltf', '.fbx', '.obj'])
const PREVIEW_GRANT_TTL_MS = 10 * 60 * 1000
const MAX_PREVIEW_BYTES = 128 * 1024 * 1024

interface CadPreviewGrant {
  rendererId: number
  workspaceRoot: string
  requestedSourcePath: string
  canonicalSourcePath: string
  sourceHash: string
  previewPath: string
  format: CadPreviewFormat
  expiresAt: number
}

export interface CadPreviewGrantContext {
  rendererId: number
  workspaceRoot: string
  requestedSourcePath: string
  canonicalSourcePath: string
}

export interface CadPreviewReadContext {
  rendererId: number
  workspaceRoot: string
  authorizeSource: (requestedSourcePath: string) => Promise<string>
}

function cadError(
  code: CadConversionError['code'],
  message: string,
  retryable: boolean,
  detail?: string,
): CadConversionError {
  return { code, message, retryable, detail }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.R_OK)
    return true
  } catch {
    return false
  }
}

async function fileHash(filePath: string): Promise<string> {
  const content = await readFile(filePath)
  return createHash('sha256').update(content).digest('hex')
}

function getExtension(filePath: string): string {
  return extname(filePath).toLowerCase()
}

function isPathWithin(root: string, target: string): boolean {
  const pathFromRoot = relative(resolve(root), resolve(target))
  return pathFromRoot === '' || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== '..')
}

function normalizeTargetFormat(format?: CadPreviewFormat): CadPreviewFormat {
  if (format === 'obj' || format === 'glb') return format
  return 'stl'
}

function buildFreeCadScript(): string {
  return `
import json
import sys
import FreeCAD as App
import Import
import Mesh

input_path, output_path, metadata_path = sys.argv[sys.argv.index('--pass') + 1:]
doc = App.newDocument("CCLinkStudioCadConversion")
Import.insert(input_path, doc.Name)
App.ActiveDocument.recompute()
objects = []
for obj in doc.Objects:
    if hasattr(obj, "Shape") and not obj.Shape.isNull():
        objects.append(obj)
if not objects:
    raise RuntimeError("FreeCAD did not find any shape objects in the STEP file")
bbox = None
for obj in objects:
    shape_bbox = obj.Shape.BoundBox
    if bbox is None:
        bbox = shape_bbox
    else:
        bbox.add(shape_bbox)
Mesh.export(objects, output_path)
metadata = {
    "inputPath": input_path,
    "previewPath": output_path,
    "previewFormat": "stl",
    "unit": "mm",
    "unitConfidence": "cad-backend",
    "generatedAt": App.Version()[0] if hasattr(App, "Version") else "",
    "generator": "FreeCAD",
    "diagnostics": [],
}
if bbox is not None:
    metadata["bounds"] = {
        "min": {"x": bbox.XMin, "y": bbox.YMin, "z": bbox.ZMin},
        "max": {"x": bbox.XMax, "y": bbox.YMax, "z": bbox.ZMax},
        "size": {"x": bbox.XLength, "y": bbox.YLength, "z": bbox.ZLength},
    }
with open(metadata_path, "w", encoding="utf-8") as metadata_file:
    json.dump(metadata, metadata_file)
App.closeDocument(doc.Name)
`.trim()
}

export class CadConversionService {
  private readonly previewGrants = new Map<string, CadPreviewGrant>()

  constructor(
    private readonly getSettings: () => AppSettings,
    private readonly resolveManagedOcct: () => Promise<OcctRuntimeResource | null> = async () =>
      null,
  ) {}

  private getCacheRoot(): string {
    return join(app.getPath('userData'), 'cad-cache')
  }

  async getBackendStatus(): Promise<CadBackendStatus> {
    const settings = this.getSettings()
    if (settings.cadBackend === 'none') {
      return {
        kind: 'none',
        available: false,
        source: 'disabled',
        error: cadError('backend-not-configured', 'STEP/STP 预览未启用。', true),
      }
    }
    if (settings.cadBackend === 'local-freecad') {
      return detectFreeCad(settings.freecadPath)
    }
    if (settings.cadBackend === 'managed-freecad') {
      return {
        kind: 'managed-freecad',
        available: false,
        source: 'managed',
        error: cadError('backend-not-implemented', '托管 FreeCAD 运行时下载尚未实现。', true),
      }
    }
    const managedRuntime = await this.resolveManagedOcct()
    try {
      return await detectOpenCascade(managedRuntime)
    } finally {
      managedRuntime?.release?.()
    }
  }

  async getModelSupport(inputPath: string): Promise<CadModelSupport> {
    const extension = getExtension(inputPath)
    if (NATIVE_MODEL_EXTENSIONS.has(extension)) {
      return {
        inputPath,
        extension,
        mode: 'native-mesh',
        canPreview: true,
        requiresBackend: false,
        message: '该模型格式可直接使用内置 3D 预览器打开。',
      }
    }

    if (SUPPORTED_SOURCE_EXTENSIONS.has(extension)) {
      const backend = await this.getBackendStatus()
      return {
        inputPath,
        extension,
        mode: 'cad-conversion',
        canPreview: backend.available,
        requiresBackend: true,
        preferredFormat: 'stl',
        backend,
        message: backend.available
          ? '该 CAD 文件可通过已配置后端转换为预览 mesh。'
          : (backend.error?.message ?? '该 CAD 文件需要启用 STEP/STP 转换后端。'),
      }
    }

    return {
      inputPath,
      extension,
      mode: 'unsupported',
      canPreview: false,
      requiresBackend: false,
      message: `暂不支持预览 ${extension || 'unknown'} 文件。`,
    }
  }

  async getCacheStatus(): Promise<CadCacheStatus> {
    const settings = this.getSettings()
    const cachePath = this.getCacheRoot()
    const stats = await calculateDirectoryStats(cachePath)
    return {
      enabled: settings.cadCacheEnabled,
      limitMb: settings.cadCacheLimitMb,
      cachePath,
      entryCount: stats.entryCount,
      bytes: stats.bytes,
    }
  }

  async clearCache(): Promise<CadCacheStatus> {
    this.previewGrants.clear()
    await rm(this.getCacheRoot(), { recursive: true, force: true })
    return this.getCacheStatus()
  }

  createPreviewGrant(result: CadConvertResult, context: CadPreviewGrantContext): CadConvertResult {
    if (!result.success || !result.previewPath || !result.sourceHash || !result.format)
      return result

    this.removeExpiredPreviewGrants()
    const previewRef = randomUUID()
    this.previewGrants.set(previewRef, {
      rendererId: context.rendererId,
      workspaceRoot: resolve(context.workspaceRoot),
      requestedSourcePath: resolve(context.requestedSourcePath),
      canonicalSourcePath: resolve(context.canonicalSourcePath),
      sourceHash: result.sourceHash,
      previewPath: resolve(result.previewPath),
      format: result.format,
      expiresAt: Date.now() + PREVIEW_GRANT_TTL_MS,
    })

    return {
      ...result,
      previewRef,
      previewPath: undefined,
      metadata: result.metadata ? { ...result.metadata, previewPath: undefined } : undefined,
    }
  }

  async readPreview(
    previewRef: string,
    context: CadPreviewReadContext,
  ): Promise<CadPreviewPayload> {
    this.removeExpiredPreviewGrants()
    const grant = this.previewGrants.get(previewRef)
    if (!grant) throw new Error('CAD_PREVIEW_REF_INVALID: 预览引用不存在或已过期')
    if (grant.rendererId !== context.rendererId) {
      throw new Error('CAD_PREVIEW_REF_FORBIDDEN: 预览引用不属于当前窗口')
    }
    if (resolve(context.workspaceRoot) !== grant.workspaceRoot) {
      throw new Error('STALE_WORKSPACE: 预览引用不属于当前工作空间')
    }

    const authorizedSourcePath = resolve(await context.authorizeSource(grant.requestedSourcePath))
    if (authorizedSourcePath !== grant.canonicalSourcePath) {
      throw new Error('CAD_PREVIEW_SOURCE_CHANGED: 源文件真实路径已变化')
    }
    if ((await fileHash(grant.canonicalSourcePath)) !== grant.sourceHash) {
      throw new Error('CAD_PREVIEW_SOURCE_CHANGED: 源文件内容已变化')
    }

    const [cacheRoot, previewPath] = await Promise.all([
      realpath(this.getCacheRoot()),
      realpath(grant.previewPath),
    ])
    if (!isPathWithin(cacheRoot, previewPath)) {
      throw new Error('CAD_PREVIEW_PATH_INVALID: 预览文件不属于 CAD 缓存')
    }
    const previewStat = await stat(previewPath)
    if (!previewStat.isFile() || previewStat.size <= 0 || previewStat.size > MAX_PREVIEW_BYTES) {
      throw new Error('CAD_PREVIEW_SIZE_INVALID: 预览文件为空或超过 128 MB 上限')
    }

    const content = await readFile(previewPath)
    this.previewGrants.delete(previewRef)
    return {
      previewRef,
      format: grant.format,
      content: content.toString('base64'),
      encoding: 'base64',
      byteLength: content.byteLength,
    }
  }

  releasePreviewGrantsForRenderer(rendererId: number): void {
    for (const [previewRef, grant] of this.previewGrants) {
      if (grant.rendererId === rendererId) this.previewGrants.delete(previewRef)
    }
  }

  destroy(): void {
    this.previewGrants.clear()
  }

  async inspectModel(inputPath: string): Promise<CadInspectModelResult> {
    const diagnostics: CadDiagnostic[] = []
    const support = await this.getModelSupport(inputPath)
    if (!(await fileExists(inputPath))) {
      diagnostics.push({
        level: 'error',
        message: '源文件不存在或不可读。',
        detail: inputPath,
      })
      return {
        support,
        cacheHit: false,
        diagnostics,
      }
    }

    const sourceHash = await fileHash(inputPath)
    const metadataPath = this.getMetadataPath(sourceHash)
    const metadata = await readCadMetadata(metadataPath)
    if (metadata) {
      diagnostics.push({ level: 'info', message: '命中 CAD metadata 缓存。', detail: metadataPath })
    }

    return {
      support,
      sourceHash,
      cacheHit: Boolean(metadata),
      metadata,
      diagnostics,
    }
  }

  async convertModel(request: CadConvertRequest, transientDir?: string): Promise<CadConvertResult> {
    const diagnostics: CadDiagnostic[] = []
    const inputPath = request.inputPath
    const sourceExtension = getExtension(inputPath)
    const targetFormat = normalizeTargetFormat(request.targetFormat)

    if (!SUPPORTED_SOURCE_EXTENSIONS.has(sourceExtension)) {
      if (MESH_SOURCE_EXTENSIONS.has(sourceExtension)) {
        return {
          success: false,
          diagnostics,
          error: cadError(
            'reverse-conversion-unsupported',
            `暂不支持把 ${sourceExtension} 网格模型反向转换为 STEP/STP。`,
            false,
            'STEP/STP 是 CAD B-Rep/拓扑格式；3MF/STL/GLB/FBX 多数是三角网格。网格转 STEP 需要曲面重建或人工 CAD 重建，不能作为普通格式转换可靠完成。',
          ),
        }
      }
      return {
        success: false,
        diagnostics,
        error: cadError(
          'unsupported-format',
          `暂不支持转换 ${sourceExtension || 'unknown'} 文件。`,
          false,
        ),
      }
    }
    if (targetFormat !== 'stl') {
      return {
        success: false,
        diagnostics,
        error: cadError(
          'unsupported-format',
          `第一版 CAD 转换仅支持导出 STL，暂不支持 ${targetFormat}。`,
          true,
        ),
      }
    }
    if (!(await fileExists(inputPath))) {
      return {
        success: false,
        diagnostics,
        error: cadError('source-file-invalid', `源文件不存在或不可读: ${inputPath}`, true),
      }
    }

    const settings = this.getSettings()
    const backendStatus = await this.getBackendStatus()
    if (!backendStatus.available) {
      return {
        success: false,
        diagnostics: [
          ...diagnostics,
          {
            level: 'error',
            message: backendStatus.error?.message ?? 'CAD 转换后端不可用。',
            detail: backendStatus.error?.detail,
          },
        ],
        error: backendStatus.error ?? cadError('backend-not-found', 'CAD 转换后端不可用。', true),
      }
    }

    const sourceHash = await fileHash(inputPath)
    const cacheDir = transientDir ?? join(this.getCacheRoot(), sourceHash)
    const previewPath = join(cacheDir, `preview.${targetFormat}`)
    const metadataPath = join(cacheDir, 'metadata.json')
    if (
      !transientDir &&
      settings.cadCacheEnabled &&
      !request.force &&
      (await fileExists(previewPath))
    ) {
      diagnostics.push({ level: 'info', message: '命中 CAD 转换缓存。', detail: previewPath })
      return {
        success: true,
        previewPath,
        format: targetFormat,
        sourceHash,
        cached: true,
        metadata: await readCadMetadata(metadataPath),
        diagnostics,
      }
    }

    await mkdir(cacheDir, { recursive: true })

    diagnostics.push({
      level: 'info',
      message:
        settings.cadBackend === 'occt-experimental'
          ? '开始调用 OpenCascade 转换 STEP/STP。'
          : '开始调用 FreeCAD 转换 STEP/STP。',
      detail: `${basename(inputPath)} -> ${basename(previewPath)}`,
    })

    try {
      if (settings.cadBackend === 'occt-experimental') {
        const managedRuntime = await this.resolveManagedOcct()
        try {
          await convertStepWithOpenCascade({
            inputPath,
            outputPath: previewPath,
            metadataPath,
            previewFormat: targetFormat,
            sourceHash,
            diagnostics,
            runtime: managedRuntime,
          })
        } finally {
          managedRuntime?.release?.()
        }
      } else {
        if (!backendStatus.path) {
          return {
            success: false,
            diagnostics,
            error: cadError('backend-not-found', 'FreeCAD 可执行文件路径不可用。', true),
          }
        }
        const execution = execFileAsync(
          backendStatus.path,
          ['-c', '--pass', inputPath, previewPath, metadataPath],
          {
            timeout: DEFAULT_CONVERSION_TIMEOUT_MS,
            maxBuffer: 4 * 1024 * 1024,
          },
        )
        // FreeCADCmd accepts adapter source on its Python console; positional .py
        // arguments are interpreted as documents on macOS.
        execution.child.stdin?.on('error', () => {
          /* execution reports process errors */
        })
        execution.child.stdin?.end('exec(' + JSON.stringify(buildFreeCadScript()) + ')\n')
        await execution
      }
      const outputStat = await stat(previewPath).catch(() => null)
      if (!outputStat || outputStat.size <= 0) {
        return {
          success: false,
          diagnostics,
          error: cadError(
            'conversion-empty-output',
            'FreeCAD 转换完成，但没有生成有效预览文件。',
            true,
          ),
        }
      }
      const metadata = await normalizeCadMetadata({
        metadataPath,
        inputPath,
        previewPath,
        previewFormat: targetFormat,
        sourceHash,
        diagnostics,
      })
      diagnostics.push({
        level: 'info',
        message:
          settings.cadBackend === 'occt-experimental' ? 'OpenCascade 转换完成。' : 'CAD 转换完成。',
        detail: previewPath,
      })
      if (!transientDir && settings.cadCacheEnabled) {
        await this.pruneCacheIfNeeded(diagnostics)
      }
      return {
        success: true,
        previewPath,
        format: targetFormat,
        sourceHash,
        cached: false,
        metadata,
        diagnostics,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const timedOut = /timed out|timeout/i.test(message)
      return {
        success: false,
        diagnostics,
        error: cadError(
          timedOut ? 'conversion-timeout' : 'unknown',
          timedOut
            ? 'CAD 转换超时。'
            : settings.cadBackend === 'occt-experimental'
              ? 'OpenCascade 转换失败。'
              : 'FreeCAD 转换失败。',
          true,
          message,
        ),
      }
    }
  }

  private async pruneCacheIfNeeded(diagnostics: CadDiagnostic[]): Promise<void> {
    const settings = this.getSettings()
    const limitBytes = Math.max(settings.cadCacheLimitMb, 128) * 1024 * 1024
    const cacheRoot = this.getCacheRoot()
    const entries = await readCacheEntries(cacheRoot)
    const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    if (totalBytes <= limitBytes) return

    let bytesAfterPrune = totalBytes
    const removableEntries = entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const entry of removableEntries) {
      if (bytesAfterPrune <= limitBytes) break
      await rm(entry.path, { recursive: true, force: true })
      bytesAfterPrune -= entry.bytes
    }

    diagnostics.push({
      level: 'info',
      message: 'CAD 转换缓存已按上限清理。',
      detail: `${Math.round(totalBytes / 1024 / 1024)} MB -> ${Math.max(0, Math.round(bytesAfterPrune / 1024 / 1024))} MB`,
    })
  }

  private getMetadataPath(sourceHash: string): string {
    return join(this.getCacheRoot(), sourceHash, 'metadata.json')
  }

  private removeExpiredPreviewGrants(): void {
    const now = Date.now()
    for (const [previewRef, grant] of this.previewGrants) {
      if (grant.expiresAt <= now) this.previewGrants.delete(previewRef)
    }
  }
}

async function normalizeCadMetadata({
  metadataPath,
  inputPath,
  previewPath,
  previewFormat,
  sourceHash,
  diagnostics,
}: {
  metadataPath: string
  inputPath: string
  previewPath: string
  previewFormat: CadPreviewFormat
  sourceHash: string
  diagnostics: CadDiagnostic[]
}): Promise<CadModelMetadata> {
  const raw = (await readCadMetadata(metadataPath)) ?? null
  const metadata: CadModelMetadata = {
    inputPath,
    sourceHash,
    previewPath,
    previewFormat,
    bounds: raw?.bounds,
    unit: raw?.unit ?? 'unknown',
    unitConfidence: raw?.unitConfidence ?? 'unknown',
    generatedAt: new Date().toISOString(),
    generator: raw?.generator ?? 'FreeCAD',
    diagnostics: raw?.diagnostics ?? [],
  }
  if (!metadata.bounds) {
    diagnostics.push({
      level: 'warning',
      message: 'CAD 转换完成，但未提取到结构件包围盒。',
      detail: metadataPath,
    })
  }
  await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf-8')
  return metadata
}

async function readCadMetadata(metadataPath: string): Promise<CadModelMetadata | undefined> {
  try {
    const raw = JSON.parse(await readFile(metadataPath, 'utf-8')) as Partial<CadModelMetadata>
    if (!raw || typeof raw !== 'object') return undefined
    if (!raw.inputPath || !raw.generatedAt || !raw.generator) return undefined
    return {
      inputPath: raw.inputPath,
      sourceHash: raw.sourceHash,
      previewPath: raw.previewPath,
      previewFormat: raw.previewFormat,
      bounds: normalizeBounds(raw.bounds),
      unit: raw.unit ?? 'unknown',
      unitConfidence: raw.unitConfidence ?? 'unknown',
      generatedAt: raw.generatedAt,
      generator: raw.generator,
      diagnostics: Array.isArray(raw.diagnostics) ? raw.diagnostics : [],
    }
  } catch {
    return undefined
  }
}

function normalizeBounds(bounds: unknown): CadModelBounds | undefined {
  if (!bounds || typeof bounds !== 'object') return undefined
  const candidate = bounds as Partial<CadModelBounds>
  const min = normalizeVector(candidate.min)
  const max = normalizeVector(candidate.max)
  const size = normalizeVector(candidate.size)
  if (!min || !max || !size) return undefined
  return { min, max, size }
}

function normalizeVector(vector: unknown): { x: number; y: number; z: number } | undefined {
  if (!vector || typeof vector !== 'object') return undefined
  const candidate = vector as { x?: unknown; y?: unknown; z?: unknown }
  const x = Number(candidate.x)
  const y = Number(candidate.y)
  const z = Number(candidate.z)
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return { x, y, z }
}

async function calculateDirectoryStats(
  directoryPath: string,
): Promise<{ entryCount: number; bytes: number }> {
  const entries = await readCacheEntries(directoryPath)
  return {
    entryCount: entries.length,
    bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
  }
}

async function readCacheEntries(
  directoryPath: string,
): Promise<Array<{ path: string; bytes: number; mtimeMs: number }>> {
  const children = await readdir(directoryPath, { withFileTypes: true }).catch(() => [])
  const entries: Array<{ path: string; bytes: number; mtimeMs: number }> = []

  for (const child of children) {
    const childPath = join(directoryPath, child.name)
    const childStat = await stat(childPath).catch(() => null)
    if (!childStat) continue
    if (child.isDirectory()) {
      entries.push({
        path: childPath,
        bytes: await directorySize(childPath),
        mtimeMs: childStat.mtimeMs,
      })
    } else {
      entries.push({
        path: childPath,
        bytes: childStat.size,
        mtimeMs: childStat.mtimeMs,
      })
    }
  }

  return entries
}

async function directorySize(directoryPath: string): Promise<number> {
  const children = await readdir(directoryPath, { withFileTypes: true }).catch(() => [])
  let bytes = 0
  for (const child of children) {
    const childPath = join(directoryPath, child.name)
    if (child.isDirectory()) {
      bytes += await directorySize(childPath)
    } else {
      const childStat = await stat(childPath).catch(() => null)
      bytes += childStat?.size ?? 0
    }
  }
  return bytes
}
