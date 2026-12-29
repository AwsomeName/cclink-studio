import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { parseDocument } from 'yaml'

export type JsonRecord = Record<string, unknown>

const SAFE_SCREEN_ID_RE = /^[^/\\:*?"<>|\p{Cc}]+$/u

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

export function assertSafeScreenId(screenId: string): void {
  if (
    !screenId ||
    screenId === '.' ||
    screenId === '..' ||
    screenId !== screenId.trim() ||
    /\.b$/i.test(screenId) ||
    !SAFE_SCREEN_ID_RE.test(screenId)
  ) {
    throw new Error('画面标识格式无效')
  }
}

/** 逐级校验 featureReal 下的相对子目录链（禁止任何一级符号链接或越出 featureReal）。 */
export async function resolveSafeSubdir(
  featureReal: string,
  segments: string[],
  createMissing: boolean,
): Promise<string | null> {
  let cursor = featureReal
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\')) {
      throw new Error('内部目录路径无效')
    }
    cursor = join(cursor, seg)
    let info: Awaited<ReturnType<typeof lstat>> | null = null
    try {
      info = await lstat(cursor)
    } catch (error) {
      if (!isEnoent(error)) throw new Error(`无法访问目录：${segments.join('/')}`)
    }
    if (!info) {
      if (!createMissing) return null
      await mkdir(cursor)
      info = await lstat(cursor)
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`目录 ${segments.join('/')} 为符号链接或非目录，已拒绝操作`)
    }
    const real = await realpath(cursor)
    if (real !== featureReal && !real.startsWith(featureReal + sep)) {
      throw new Error(`目录 ${segments.join('/')} 越出功能目录范围，已拒绝操作`)
    }
    cursor = real
  }
  return cursor
}

/** 校验目标文件路径所在目录及末级节点均非符号链接且严格在 featureReal 内。 */
export async function resolveSafeFile(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
  createParent: boolean,
): Promise<string | null> {
  if (!fileName || fileName === '.' || fileName === '..' || fileName.includes('/')) {
    throw new Error('目标文件名无效')
  }
  const dirReal = await resolveSafeSubdir(featureReal, dirSegments, createParent)
  if (!dirReal) return null
  const targetPath = join(dirReal, fileName)
  try {
    const info = await lstat(targetPath)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(
        `文件 ${[...dirSegments, fileName].join('/')} 为符号链接或非普通文件，已拒绝操作`,
      )
    }
  } catch (error) {
    if (!isEnoent(error)) {
      if (error instanceof Error && error.message.includes('已拒绝操作')) throw error
      throw new Error(`无法检查文件：${[...dirSegments, fileName].join('/')}`)
    }
  }
  return targetPath
}

export async function fileExistsSafe(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
): Promise<boolean> {
  const target = await resolveSafeFile(featureReal, dirSegments, fileName, false)
  if (!target) return false
  try {
    const info = await lstat(target)
    return info.isFile() && !info.isSymbolicLink()
  } catch (error) {
    if (isEnoent(error)) return false
    throw new Error(`无法访问文件：${[...dirSegments, fileName].join('/')}`)
  }
}

/** 仅文件不存在时返回 null；符号链接、目录或权限错误直接抛错，避免静默清空状态。 */
export async function readRegularTextStrict(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
): Promise<string | null> {
  const target = await resolveSafeFile(featureReal, dirSegments, fileName, false)
  if (!target) return null
  try {
    const info = await lstat(target)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`文件 ${[...dirSegments, fileName].join('/')} 为符号链接或非普通文件`)
    }
    return await readFile(target, 'utf8')
  } catch (error) {
    if (isEnoent(error)) return null
    throw error
  }
}

export async function readJsonFileStrict(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
): Promise<JsonRecord> {
  const text = await readRegularTextStrict(featureReal, dirSegments, fileName)
  if (text === null) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`状态文件格式损坏：${[...dirSegments, fileName].join('/')}`)
  }
  if (!isRecord(parsed)) {
    throw new Error(`状态文件内容不是有效对象：${[...dirSegments, fileName].join('/')}`)
  }
  return parsed
}

export function parseStrictYamlRecord(text: string, label: string): JsonRecord {
  try {
    const doc = parseDocument(text)
    if (doc.errors.length > 0) throw new Error(`${label} 格式损坏`)
    const value: unknown = doc.toJS({ maxAliasCount: 20 })
    if (!isRecord(value)) throw new Error(`${label} 内容不是字段集合`)
    return value
  } catch (error) {
    if (error instanceof Error && error.message.includes(label)) throw error
    throw new Error(`${label} 格式损坏`)
  }
}

export async function writeAtomicSafe(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
  content: string | Uint8Array,
  assertCurrent?: () => void,
  mode?: number,
): Promise<string> {
  assertCurrent?.()
  const targetPath = await resolveSafeFile(featureReal, dirSegments, fileName, true)
  if (!targetPath) throw new Error('目标路径无效')
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
  try {
    await writeFile(tempPath, content, { flag: 'wx', mode })
    assertCurrent?.()
    await rename(tempPath, targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(tempPath).catch(() => {})
    throw error
  }
  return targetPath
}

export async function writeAtomicJsonSafe(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
  value: unknown,
  assertCurrent?: () => void,
): Promise<void> {
  await writeAtomicSafe(
    featureReal,
    dirSegments,
    fileName,
    `${JSON.stringify(value, null, 2)}\n`,
    assertCurrent,
  )
}

export async function unlinkSafe(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
): Promise<void> {
  const targetPath = await resolveSafeFile(featureReal, dirSegments, fileName, false)
  if (!targetPath) return
  try {
    await unlink(targetPath)
  } catch (error) {
    if (!isEnoent(error)) throw error
  }
}

/**
 * 核验目标功能目录严格位于工作空间真实的 product/ 之下（拒绝任何符号链接逃逸）。
 */
export async function resolveVerifiedFeatureDir(
  workspacePath: string,
  featurePath: string,
): Promise<{ workspaceReal: string; productReal: string; featureReal: string }> {
  const workspaceReal = await realpath(workspacePath)
  const productPath = join(workspaceReal, 'product')
  let productLink: Awaited<ReturnType<typeof lstat>>
  try {
    productLink = await lstat(productPath)
  } catch {
    throw new Error('当前工作空间缺少 product/ 目录')
  }
  if (productLink.isSymbolicLink() || !productLink.isDirectory()) {
    throw new Error('product/ 目录无效或为符号链接，已拒绝写入')
  }
  const productReal = await realpath(productPath)
  if (productReal !== productPath) {
    throw new Error('product/ 路径越出当前工作空间，已拒绝写入')
  }

  const segments = featurePath.split('/')
  if (segments[0] !== 'product' || segments.some((p) => !p || p === '.' || p === '..')) {
    throw new Error('功能目录路径无效')
  }
  let cursor = workspaceReal
  for (const segment of segments) {
    cursor = join(cursor, segment)
    const info = await lstat(cursor).catch(() => null)
    if (!info || info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error('目标功能目录不存在或包含符号链接，已拒绝写入')
    }
  }
  const featureReal = await realpath(cursor)
  if (featureReal !== productReal && !featureReal.startsWith(productReal + sep)) {
    throw new Error('功能目录越出 product/ 范围，已拒绝写入')
  }
  return { workspaceReal, productReal, featureReal }
}

// 按功能目录串行排队写盘，define 与 develop 共用同一把功能锁，杜绝并发覆盖冲突。
const featureLocks = new Map<string, Promise<unknown>>()

export async function withFeatureLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = featureLocks.get(key) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(task)
  featureLocks.set(key, run)
  try {
    return await run
  } finally {
    if (featureLocks.get(key) === run) featureLocks.delete(key)
  }
}

// 所有产品写入按同一顺序取锁。树事务只取根锁，绝不在持有功能锁时反向等待。
export function withProductRootLock<T>(productReal: string, task: () => Promise<T>): Promise<T> {
  return withFeatureLock('product-root:' + productReal, task)
}

export function withProductFeatureLock<T>(
  productReal: string,
  featureReal: string,
  task: () => Promise<T>,
): Promise<T> {
  return withProductRootLock(productReal, async () => {
    if (await fileExistsSafe(productReal, [], 'pending-change.yaml'))
      throw Error('请先在产品总览恢复未完成的目录变更')
    // 等锁期间目录可能已被移动。禁止旧请求重建原目录或跟随替换进来的链接。
    if (
      (await realpath(productReal)) !== productReal ||
      !(await resolveSafeSubdir(
        productReal,
        featureReal.slice(productReal.length + 1).split(sep),
        false,
      ))
    ) {
      throw Error('功能目录已变更，请刷新')
    }
    return withFeatureLock(featureReal, task)
  })
}
