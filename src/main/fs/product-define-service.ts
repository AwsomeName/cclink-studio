import { randomUUID } from 'node:crypto'
import { rmdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { ProductDefineAction, ProductDefineResult } from '../../shared/app-development'
import { mockupDigest } from './product-digest'
import {
  assertSafeScreenId,
  fileExistsSafe,
  isRecord,
  parseStrictYamlRecord,
  readJsonFileStrict,
  readRegularTextStrict,
  resolveSafeSubdir,
  resolveVerifiedFeatureDir,
  unlinkSafe,
  withProductFeatureLock,
  writeAtomicJsonSafe,
  writeAtomicSafe,
  type JsonRecord,
} from './product-fs-guard'

const BUSY_DEV_STATUSES = new Set(['开发中', '待审查'])

export interface ProductDefineOptions {
  assertCurrent?: () => void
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
    ? nodeData.screens
        .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
        .map((s) => s.trim())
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
    if (typeof parsed.title === 'string' && parsed.title.trim()) {
      screenName = parsed.title.trim()
    } else if (typeof parsed.name === 'string' && parsed.name.trim()) {
      screenName = parsed.name.trim()
    }
  }
  return { screenName, screenYamlText }
}

/** 撤回设计确认或挑 A/B 后同步清理 runs/4-iterate/screens.json 中对应的过期用例确认与最终签收。 */
async function clearStaleIterateForScreen(
  featureReal: string,
  screenId: string,
  assertCurrent?: () => void,
): Promise<void> {
  const iterate = await readJsonFileStrict(featureReal, ['runs', '4-iterate'], 'screens.json')
  const rawConfirmed = isRecord(iterate.confirmed) ? iterate.confirmed : null
  const hasScreenConfirm = Boolean(rawConfirmed && screenId in rawConfirmed)
  const hasUnassignedConfirm = Boolean(rawConfirmed && 'unassigned' in rawConfirmed)
  const hasFinal = 'final' in iterate
  if (!hasScreenConfirm && !hasUnassignedConfirm && !hasFinal) return
  const nextIterate: JsonRecord = { ...iterate }
  if (rawConfirmed && (hasScreenConfirm || hasUnassignedConfirm)) {
    const nextConfirmed = { ...rawConfirmed }
    delete nextConfirmed[screenId]
    delete nextConfirmed.unassigned
    nextIterate.confirmed = nextConfirmed
  }
  delete nextIterate.final
  await writeAtomicJsonSafe(
    featureReal,
    ['runs', '4-iterate'],
    'screens.json',
    nextIterate,
    assertCurrent,
  )
}

async function computeCurrentDigest(
  featureReal: string,
  screenId: string,
  screenYamlText: string | null,
): Promise<string> {
  if (screenYamlText === null) return ''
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

/**
 * 执行 ① 定产品阶段的真实磁盘写操作：确认设计、撤回确认、采用方案 A/B、登记重画任务。
 */
export async function executeProductDefineAction(
  input: ProductDefineAction,
  options: ProductDefineOptions = {},
): Promise<ProductDefineResult> {
  const { assertCurrent } = options
  assertCurrent?.()
  const { workspaceReal, productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withProductFeatureLock(productReal, featureReal, async () => {
    assertCurrent?.()
    const defineSegments = ['runs', '1-define']
    const nowIso = new Date().toISOString()

    if (input.action === 'answerAsk') {
      const nodeYamlText = await readRegularTextStrict(featureReal, [], 'node.yaml')
      if (!nodeYamlText) throw new Error('功能缺少 node.yaml，无法记录待你定决策')
      const nodeData = parseStrictYamlRecord(nodeYamlText, '功能 node.yaml')
      if (nodeData.kind !== 'feature') throw new Error('目标路径不是有效的功能目录')
      const asks = Array.isArray(nodeData.asks) ? nodeData.asks : []
      if (input.askIndex < 0 || input.askIndex >= asks.length) {
        throw new Error('当前没有这项待你定可选')
      }
      const rawAsk = asks[input.askIndex]
      const choice = input.choice.trim()
      const allowedChoices: string[] = []
      if (isRecord(rawAsk)) {
        if (typeof rawAsk.suggest === 'string' && rawAsk.suggest.trim()) {
          allowedChoices.push('按推荐')
        }
        if (Array.isArray(rawAsk.other)) {
          for (const opt of rawAsk.other) {
            if (typeof opt === 'string' && opt.trim()) allowedChoices.push(opt.trim())
          }
        } else if (typeof rawAsk.other === 'string' && rawAsk.other.trim()) {
          allowedChoices.push(rawAsk.other.trim())
        }
      }
      if (choice && allowedChoices.length > 0 && !allowedChoices.includes(choice)) {
        throw new Error('请选择已有的待你定方案')
      }
      const review = await readJsonFileStrict(featureReal, defineSegments, 'review.json')
      const nextAsks = isRecord(review.asks) ? { ...review.asks } : {}
      if (choice) nextAsks[String(input.askIndex)] = choice
      else delete nextAsks[String(input.askIndex)]
      await writeAtomicJsonSafe(
        featureReal,
        defineSegments,
        'review.json',
        { ...review, asks: nextAsks, at: nowIso },
        assertCurrent,
      )
      return {
        ok: true,
        action: 'answerAsk',
        featurePath: input.featurePath,
        screenId: `ask-${input.askIndex}`,
        message: choice
          ? `已记录第 ${input.askIndex + 1} 项待你定决策：${choice}`
          : `已撤回第 ${input.askIndex + 1} 项待你定选择`,
      }
    }

    assertSafeScreenId(input.screenId)
    const { screenName, screenYamlText } = await assertOwnScreen(featureReal, input.screenId)
    const hasBYaml = await fileExistsSafe(featureReal, ['screens'], `${input.screenId}.b.yaml`)
    const hasBHtml = await fileExistsSafe(featureReal, ['mockups', 'b'], `${input.screenId}.html`)
    const hasB = hasBYaml || hasBHtml
    const busy = await isScreenDevBusy(featureReal, input.screenId)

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
      await clearStaleIterateForScreen(featureReal, input.screenId, assertCurrent)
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
      await clearStaleIterateForScreen(featureReal, input.screenId, assertCurrent)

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
