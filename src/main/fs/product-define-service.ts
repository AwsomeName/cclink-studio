import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { parseDocument } from 'yaml'
import type { ProductDefineAction, ProductDefineResult } from '../../shared/app-development'
import { mockupDigest } from './product-digest'

type JsonRecord = Record<string, unknown>

const BUSY_DEV_STATUSES = new Set(['开发中', '待审查'])
const SAFE_SCREEN_ID_RE = /^[^/\\:*?"<>|\p{Cc}]+$/u

export interface ProductDefineOptions {
  assertCurrent?: () => void
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

function assertSafeScreenId(screenId: string): void {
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
async function resolveSafeSubdir(
  featureReal: string,
  segments: string[],
  createMissing: boolean,
): Promise<string | null> {
  let cursor = featureReal
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') throw new Error('内部目录路径无效')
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
async function resolveSafeFile(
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

async function fileExistsSafe(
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
async function readRegularTextStrict(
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

async function readJsonFileStrict(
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

function parseStrictYamlRecord(text: string, label: string): JsonRecord {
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

async function writeAtomicSafe(
  featureReal: string,
  dirSegments: string[],
  fileName: string,
  content: string | Uint8Array,
  assertCurrent?: () => void,
): Promise<string> {
  assertCurrent?.()
  const targetPath = await resolveSafeFile(featureReal, dirSegments, fileName, true)
  if (!targetPath) throw new Error('目标路径无效')
  const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
  try {
    await writeFile(tempPath, content)
    assertCurrent?.()
    await rename(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
  return targetPath
}

async function writeAtomicJsonSafe(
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

async function unlinkSafe(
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
async function resolveVerifiedFeatureDir(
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

/** 检查该画面当前是否正处于开发中或待审查状态；状态文件损坏时 fail-closed 拒绝写盘。 */
async function isScreenDevBusy(featureReal: string, screenId: string): Promise<boolean> {
  const devJson = await readJsonFileStrict(featureReal, ['runs', '2-develop'], 'screens.json')
  const jobs = isRecord(devJson.jobs) ? devJson.jobs : {}
  const sorted = Object.values(jobs)
    .filter((j): j is JsonRecord => isRecord(j))
    .sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0
      const bo = typeof b.order === 'number' ? b.order : 0
      return ao - bo
    })
  let latestStatus = ''
  for (const job of sorted) {
    const screens = isRecord(job.screens) ? job.screens : {}
    if (screenId in screens && typeof job.status === 'string') {
      latestStatus = job.status
    }
  }
  return BUSY_DEV_STATUSES.has(latestStatus)
}

/** 核验该画面属于当前功能目录（禁止对非本功能画面或未声明画面写盘）。 */
async function assertOwnScreen(
  featureReal: string,
  screenId: string,
): Promise<{ screenName: string; screenYamlText: string | null }> {
  const nodeYamlText = await readRegularTextStrict(featureReal, [], 'node.yaml')
  if (!nodeYamlText) throw new Error('功能缺少 node.yaml，无法核验画面归属')
  const nodeData = parseStrictYamlRecord(nodeYamlText, '功能 node.yaml')
  if (nodeData.kind !== 'feature') {
    throw new Error('目标路径不是有效的功能目录')
  }

  const declared = Array.isArray(nodeData.screens)
    ? nodeData.screens.filter((s): s is string => typeof s === 'string')
    : []
  if (declared.length > 0 && !declared.includes(screenId)) {
    throw new Error('只能操作本功能自己的画面')
  }

  const screenYamlText = await readRegularTextStrict(featureReal, ['screens'], `${screenId}.yaml`)
  const hasBYaml = await fileExistsSafe(featureReal, ['screens'], `${screenId}.b.yaml`)
  if (screenYamlText === null && !hasBYaml) {
    throw new Error('未找到该画面的说明文件')
  }

  let screenName = screenId
  if (screenYamlText !== null) {
    const parsed = parseStrictYamlRecord(screenYamlText, `画面 ${screenId}.yaml`)
    if (typeof parsed.name === 'string' && parsed.name.trim()) {
      screenName = parsed.name.trim()
    }
  }
  return { screenName, screenYamlText }
}

async function computeCurrentDigest(
  featureReal: string,
  screenId: string,
  screenYamlText: string | null,
): Promise<string> {
  if (screenYamlText === null) return ''
  // 已在 assertOwnScreen 中校验过 YAML 合法性
  const htmlText = await readRegularTextStrict(featureReal, ['mockups'], `${screenId}.html`)
  if (htmlText === null) return ''
  return mockupDigest(htmlText)
}

async function archiveBufferSafe(
  featureReal: string,
  workspaceReal: string,
  side: 'a' | 'b',
  archiveFileName: string,
  content: Buffer,
  assertCurrent?: () => void,
): Promise<string> {
  const historySegments = ['runs', '1-define', 'history']
  let targetName = `${side}-${archiveFileName}`
  if (await fileExistsSafe(featureReal, historySegments, targetName)) {
    targetName = `${side}-${randomUUID().slice(0, 8)}-${archiveFileName}`
  }
  const written = await writeAtomicSafe(
    featureReal,
    historySegments,
    targetName,
    content,
    assertCurrent,
  )
  return relative(workspaceReal, written).replaceAll('\\', '/')
}

function adjustRelativeSharedPaths(
  html: string,
  productReal: string,
  fromDir: string,
  toDir: string,
): string {
  const sharedDir = join(productReal, '_shared')
  const oldRel = `${relative(fromDir, sharedDir).replaceAll('\\', '/')}/`
  const newRel = `${relative(toDir, sharedDir).replaceAll('\\', '/')}/`
  if (!oldRel || oldRel === newRel) return html
  return html.replaceAll(oldRel, newRel)
}

// 按功能目录串行排队写盘，避免并发写 review.json / A/B 搬迁冲突。
const featureLocks = new Map<string, Promise<unknown>>()

async function withFeatureLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = featureLocks.get(key) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(task)
  featureLocks.set(key, run)
  try {
    return await run
  } finally {
    if (featureLocks.get(key) === run) featureLocks.delete(key)
  }
}

/**
 * 执行 ① 定产品阶段的真实磁盘写操作：确认设计、撤回确认、采用方案 A/B、登记重画任务。
 */
export async function executeProductDefineAction(
  input: ProductDefineAction,
  options: ProductDefineOptions = {},
): Promise<ProductDefineResult> {
  const { assertCurrent } = options
  assertCurrent?.()
  assertSafeScreenId(input.screenId)
  const { workspaceReal, productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withFeatureLock(featureReal, async () => {
    assertCurrent?.()
    const { screenName, screenYamlText } = await assertOwnScreen(featureReal, input.screenId)
    const hasBYaml = await fileExistsSafe(featureReal, ['screens'], `${input.screenId}.b.yaml`)
    const hasBHtml = await fileExistsSafe(featureReal, ['mockups', 'b'], `${input.screenId}.html`)
    const hasB = hasBYaml || hasBHtml
    const busy = await isScreenDevBusy(featureReal, input.screenId)
    const defineSegments = ['runs', '1-define']
    const nowIso = new Date().toISOString()

    if (input.action === 'confirm') {
      if (busy) throw new Error('先停下本画面的开发任务')
      if (hasB) throw new Error('请先挑选方案 A 或方案 B，再确认设计')
      const currentDigest = await computeCurrentDigest(featureReal, input.screenId, screenYamlText)
      if (!currentDigest) throw new Error('缺画面说明或效果图 HTML，无法确认设计')
      if (currentDigest !== input.expectedDigest) {
        throw new Error('画面效果图已发生变动，请重新扫描核对后再确认设计')
      }
      const review = await readJsonFileStrict(featureReal, defineSegments, 'review.json')
      const screens = isRecord(review.screens) ? { ...review.screens } : {}
      const rawPrev = screens[input.screenId]
      const prev: JsonRecord = isRecord(rawPrev) ? { ...rawPrev } : {}
      const alreadyConfirmed =
        prev.digest === currentDigest && typeof prev.confirmation === 'string'
      const confirmation = alreadyConfirmed
        ? (prev.confirmation as string)
        : randomUUID().replaceAll('-', '')
      screens[input.screenId] = { ...prev, digest: currentDigest, confirmation }
      await writeAtomicJsonSafe(
        featureReal,
        defineSegments,
        'review.json',
        { ...review, screens, at: nowIso },
        assertCurrent,
      )
      return {
        ok: true,
        action: 'confirm',
        featurePath: input.featurePath,
        screenId: input.screenId,
        digest: currentDigest,
        confirmation,
        message: `已确认「${screenName}」设计定稿`,
      }
    }

    if (input.action === 'withdraw') {
      if (busy) throw new Error('先停下本画面的开发任务')
      if (input.expectedDigest) {
        const currentDigest = await computeCurrentDigest(
          featureReal,
          input.screenId,
          screenYamlText,
        )
        if (currentDigest && currentDigest !== input.expectedDigest) {
          throw new Error('画面已变动，请刷新后再操作')
        }
      }
      const review = await readJsonFileStrict(featureReal, defineSegments, 'review.json')
      const screens = isRecord(review.screens) ? { ...review.screens } : {}
      const rawPrev = screens[input.screenId]
      const prev: JsonRecord = isRecord(rawPrev) ? { ...rawPrev } : {}
      delete prev.digest
      screens[input.screenId] = prev
      await writeAtomicJsonSafe(
        featureReal,
        defineSegments,
        'review.json',
        { ...review, screens, at: nowIso },
        assertCurrent,
      )
      return {
        ok: true,
        action: 'withdraw',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: `已撤回「${screenName}」的设计确认`,
      }
    }

    if (input.action === 'pick') {
      if (busy) throw new Error('先停下本画面的开发任务')
      if (!hasB) throw new Error('当前画面没有备选方案 B')

      // 写前将全部待读写内容预读并校验到内存，杜绝写到一半才发现 review.json 或 B YAML 损坏！
      const review = await readJsonFileStrict(featureReal, defineSegments, 'review.json')
      const aHtmlText = await readRegularTextStrict(
        featureReal,
        ['mockups'],
        `${input.screenId}.html`,
      )
      const bYamlText = await readRegularTextStrict(
        featureReal,
        ['screens'],
        `${input.screenId}.b.yaml`,
      )
      const bHtmlText = await readRegularTextStrict(
        featureReal,
        ['mockups', 'b'],
        `${input.screenId}.html`,
      )
      if (input.side === 'b' && bYamlText !== null) {
        parseStrictYamlRecord(bYamlText, '备选方案 B 说明文件')
      }

      const archivedPaths: string[] = []

      if (input.side === 'b') {
        // 1) 先归档原方案 A
        if (screenYamlText !== null) {
          archivedPaths.push(
            await archiveBufferSafe(
              featureReal,
              workspaceReal,
              'a',
              `${input.screenId}.yaml`,
              Buffer.from(screenYamlText, 'utf8'),
              assertCurrent,
            ),
          )
        }
        if (aHtmlText !== null) {
          archivedPaths.push(
            await archiveBufferSafe(
              featureReal,
              workspaceReal,
              'a',
              `${input.screenId}.html`,
              Buffer.from(aHtmlText, 'utf8'),
              assertCurrent,
            ),
          )
        }

        // 2) 原子写入正式 A 位文件（尚未删除 B，异常时可安全重试）
        if (bYamlText !== null) {
          await writeAtomicSafe(
            featureReal,
            ['screens'],
            `${input.screenId}.yaml`,
            bYamlText,
            assertCurrent,
          )
        }
        if (bHtmlText !== null) {
          const fromDir = join(featureReal, 'mockups', 'b')
          const toDir = join(featureReal, 'mockups')
          const adjusted = adjustRelativeSharedPaths(bHtmlText, productReal, fromDir, toDir)
          await writeAtomicSafe(
            featureReal,
            ['mockups'],
            `${input.screenId}.html`,
            adjusted,
            assertCurrent,
          )
        }
      } else {
        // 1) 采用方案 A：先归档方案 B
        if (bYamlText !== null) {
          archivedPaths.push(
            await archiveBufferSafe(
              featureReal,
              workspaceReal,
              'b',
              `${input.screenId}.yaml`,
              Buffer.from(bYamlText, 'utf8'),
              assertCurrent,
            ),
          )
        }
        if (bHtmlText !== null) {
          archivedPaths.push(
            await archiveBufferSafe(
              featureReal,
              workspaceReal,
              'b',
              `${input.screenId}.html`,
              Buffer.from(bHtmlText, 'utf8'),
              assertCurrent,
            ),
          )
        }
      }

      // 3) 原子写入 review.json
      const screens = isRecord(review.screens) ? { ...review.screens } : {}
      const rawPrev = screens[input.screenId]
      const prev: JsonRecord = isRecord(rawPrev) ? { ...rawPrev } : {}
      delete prev.digest
      prev.pick = input.side
      screens[input.screenId] = prev
      await writeAtomicJsonSafe(
        featureReal,
        defineSegments,
        'review.json',
        { ...review, screens, at: nowIso },
        assertCurrent,
      )

      // 4) 最后再清理原 B 文件与空目录
      if (hasBYaml) await unlinkSafe(featureReal, ['screens'], `${input.screenId}.b.yaml`)
      if (hasBHtml) await unlinkSafe(featureReal, ['mockups', 'b'], `${input.screenId}.html`)
      const bDirReal = await resolveSafeSubdir(featureReal, ['mockups', 'b'], false).catch(
        () => null,
      )
      if (bDirReal) {
        await rmdir(bDirReal).catch(() => {})
      }

      return {
        ok: true,
        action: 'pick',
        featurePath: input.featurePath,
        screenId: input.screenId,
        archivedPaths,
        message: `已采用方案 ${input.side.toUpperCase()}，另一套已归档至 runs/1-define/history/；请复核后点击「确认设计」`,
      }
    }

    // action === 'redraw'
    if (busy) throw new Error('先停下本画面的开发任务')
    const turnId = randomUUID().replaceAll('-', '')
    const note = input.note?.trim() ?? ''
    const engine = input.engine?.trim() || 'studio-agent'
    const record = {
      turnId,
      engine,
      state: 'queued',
      note,
      startedAt: nowIso,
    }
    const redrawMap = await readJsonFileStrict(featureReal, defineSegments, 'redraw.json')
    redrawMap[input.screenId] = record
    await writeAtomicJsonSafe(featureReal, defineSegments, 'redraw.json', redrawMap, assertCurrent)
    await writeAtomicJsonSafe(
      featureReal,
      [...defineSegments, 'tasks'],
      `${turnId}.json`,
      {
        ...record,
        screen: input.screenId,
        featurePath: input.featurePath,
      },
      assertCurrent,
    )

    const relScreenYaml = `${input.featurePath}/screens/${input.screenId}.yaml`
    const relMockupHtml = `${input.featurePath}/mockups/${input.screenId}.html`
    const promptLines = [
      `请重画「${screenName}」的效果图，并严格按产品规格更新对应文件：`,
      `- 画面规格：${relScreenYaml}`,
      `- 目标效果图：${relMockupHtml}`,
      '- 要求：保留并兼容现有 section[data-state] 状态切换结构与 _shared/mockup-kit/frame.js 协议，不要改动其他功能的资料。',
    ]
    if (note) promptLines.push(`- 本次重画意见：${note}`)

    return {
      ok: true,
      action: 'redraw',
      featurePath: input.featurePath,
      screenId: input.screenId,
      turnId,
      prompt: promptLines.join('\n'),
      message: `已登记重画请求（${turnId.slice(0, 8)}）`,
    }
  })
}
