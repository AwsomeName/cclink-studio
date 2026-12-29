import { clearCaseSignoffs } from './product-signoffs'
import {
  saveProductRecords,
  runFields,
  type ProductRuns,
  type ProductBinding,
} from './product-runs'
import { sha256Text } from './product-digest'
import { randomUUID } from 'node:crypto'
import { rmdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { ProductDefineAction, ProductDefineResult } from '../../shared/app-development'
import {
  discoverDeliverables,
  evaluatePage,
  readDesignSource,
  getLatestJobByScreen,
  normalizeJobStatus,
} from './product-deliverables'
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
  runs?: ProductRuns
  assertCurrent?: () => void
}

/** 检查该画面当前是否正处于开发中或待审查状态；状态文件损坏时 fail-closed 拒绝写盘。 */
async function isScreenDevBusy(
  featureReal: string,
  screenId: string,
  path: string,
  runs?: ProductRuns,
): Promise<boolean> {
  const devJson = await readJsonFileStrict(featureReal, ['runs', '2-develop'], 'screens.json')
  const jobs = isRecord(devJson.jobs) ? devJson.jobs : {}
  runs?.reconcile(path, jobs, 'develop')
  const latest = getLatestJobByScreen(jobs).get(screenId)
  return !!latest && BUSY_DEV_STATUSES.has(normalizeJobStatus(latest.job))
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

    const invalidate = async (pages: string[]) => {
      const iterate = await readJsonFileStrict(featureReal, ['runs', '4-iterate'], 'screens.json')
      const next = clearCaseSignoffs(iterate, new Set([...pages, 'unassigned']))
      if (next)
        await saveProductRecords(
          productReal,
          [[input.featurePath + '/runs/4-iterate/screens.json', next]],
          assertCurrent,
        )
    }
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
      if (
        (isRecord(review.asks) ? review.asks[input.askIndex] : undefined) !==
        nextAsks[input.askIndex]
      ) {
        const links = isRecord(nodeData.askLinks) ? Object.entries(nodeData.askLinks) : []
        const owners = links
          .filter(([, ids]) => Array.isArray(ids) && ids.includes(input.askIndex))
          .map(([id]) => id)
        await invalidate(
          owners.length ? owners : Object.keys(isRecord(review.screens) ? review.screens : {}),
        )
      }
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
    const { runs } = options
    const redrawMap = await readJsonFileStrict(featureReal, defineSegments, 'redraw.json')
    runs?.reconcile(input.workspacePath, redrawMap, 'redraw')
    const previous = redrawMap[input.screenId]
    const task = (jobId: string) => ({
      kind: 'redraw' as const,
      jobId,
      workspacePath: input.workspacePath,
      productReal,
      featurePath: input.featurePath,
      screenId: input.screenId,
    })
    if (input.action === 'cancelRedraw') {
      if (
        !runs ||
        !isRecord(previous) ||
        previous.turnId !== input.turnId ||
        previous.state !== 'running'
      )
        throw Error('重画任务已变化')
      await runs.cancel(task(input.turnId), previous)
      previous.state = '已取消'
      await saveRedraw(productReal, redrawMap, input.screenId, input.featurePath)
      return {
        ok: true,
        action: input.action,
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: '已取消重画',
      }
    }
    const node = parseStrictYamlRecord(
      (await readRegularTextStrict(featureReal, [], 'node.yaml')) ?? '',
      '功能 node.yaml',
    )
    if (node.kind !== 'feature') throw new Error('目标路径不是有效的功能目录')
    const { ids, scenes } = await discoverDeliverables(featureReal, node)
    const scene = scenes.has(input.screenId)
    if (scene && input.action !== 'confirm' && input.action !== 'withdraw')
      throw new Error('无界面场景不支持挑选或重画样稿')
    const source = await readDesignSource(featureReal, input.screenId, scene)
    const { title: screenName, raw: screenYamlText, hasB } = source
    const hasBYaml =
      hasB && (await fileExistsSafe(featureReal, ['screens'], `${input.screenId}.b.yaml`))
    const hasBHtml =
      hasB && (await fileExistsSafe(featureReal, ['mockups', 'b'], `${input.screenId}.html`))
    if (!ids.includes(input.screenId) && !(hasBYaml && !Array.isArray(node.screens)))
      throw new Error('只能操作本功能自己的画面')
    if (screenYamlText === null && !hasBYaml) throw new Error('未找到该画面的说明文件')
    if (
      input.action === 'redraw' &&
      input.requestId &&
      isRecord(previous) &&
      previous.requestId === input.requestId
    ) {
      if (previous.note !== (input.note?.trim() ?? ''))
        throw Error('同请求标识对应的重画意见已变化')
      return {
        ok: true,
        action: input.action,
        featurePath: input.featurePath,
        screenId: input.screenId,
        turnId: String(previous.turnId),
        ...runFields(previous),
        message: '已复用重画请求',
      }
    }
    if (isRecord(previous) && previous.state === 'running')
      throw Error('本页正在重画，请先取消任务')
    const busy = await isScreenDevBusy(featureReal, input.screenId, input.workspacePath, runs)

    if (input.action === 'confirm') {
      if (busy) throw new Error('先停下本画面的开发任务')
      if (hasB) throw new Error('请先挑选方案 A 或方案 B，再确认设计')
      const review = await readJsonFileStrict(featureReal, defineSegments, 'review.json')
      const currentDigest = evaluatePage(input.screenId, source, node, review).v2
      if (!currentDigest) throw new Error('缺画面说明或效果图 HTML，无法确认设计')
      if (currentDigest !== input.expectedDigest) {
        throw new Error('设计依据已发生变动，请重新扫描核对后再确认设计')
      }
      const screens = isRecord(review.screens) ? { ...review.screens } : {}
      const rawPrev = screens[input.screenId]
      const prev: JsonRecord = isRecord(rawPrev) ? { ...rawPrev } : {}
      const alreadyConfirmed =
        prev.digestVersion === 2 &&
        prev.digest === currentDigest &&
        typeof prev.confirmation === 'string'
      const confirmation = alreadyConfirmed
        ? (prev.confirmation as string)
        : randomUUID().replaceAll('-', '')
      screens[input.screenId] = { ...prev, digestVersion: 2, digest: currentDigest, confirmation }
      await writeAtomicJsonSafe(
        featureReal,
        defineSegments,
        'review.json',
        { ...review, screens, at: nowIso },
        assertCurrent,
      )
      if (!alreadyConfirmed) await invalidate([input.screenId])
      return {
        ok: true,
        action: 'confirm',
        featurePath: input.featurePath,
        screenId: input.screenId,
        digestVersion: 2,
        digest: currentDigest,
        confirmation,
        message: `已确认「${screenName}」设计定稿`,
      }
    }

    if (input.action === 'withdraw') {
      if (busy) throw new Error('先停下本画面的开发任务')
      const review = await readJsonFileStrict(featureReal, defineSegments, 'review.json')
      const { digest } = evaluatePage(input.screenId, source, node, review)
      if (input.expectedDigest && digest && input.expectedDigest !== digest)
        throw new Error('画面已变动，请刷新后再操作')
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
      await invalidate([input.screenId])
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
      await invalidate([input.screenId])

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
    const record: JsonRecord = {
      turnId,
      engine,
      state: 'queued',
      note,
      startedAt: nowIso,
      requestId: input.requestId,
      beforeDigest: source.html === null ? null : sha256Text(source.html),
    }
    redrawMap[input.screenId] = record
    const save = (check?: () => void) =>
      saveRedraw(productReal, redrawMap, input.screenId, input.featurePath, check)
    const relScreenYaml = `${input.featurePath}/screens/${input.screenId}.yaml`
    const relMockupHtml = `${input.featurePath}/mockups/${input.screenId}.html`
    const promptLines = [
      `请重画「${screenName}」的效果图，并严格按产品规格更新对应文件：`,
      `- 画面规格：${relScreenYaml}`,
      `- 目标效果图：${relMockupHtml}`,
      '- 要求：保留并兼容现有 section[data-state] 状态切换结构与 _shared/mockup-kit/frame.js 协议，不要改动其他功能的资料。',
    ]
    promptLines.push(
      `- 结束前必须调用 appdev_report_redraw 回传 turnId=${turnId}、status（已完成或执行失败）及 detail（产物说明或失败原因）。禁止修改 runs/ 内部账本或代替用户定稿。`,
    )
    if (note) promptLines.push(`- 本次重画意见：${note}`)

    const prompt = promptLines.join('\n')
    if (runs)
      await runs.dispatch(task(turnId), record, '重画 · ' + screenName, prompt, save, assertCurrent)
    else await save(assertCurrent)
    return {
      ok: true,
      action: 'redraw',
      ...runFields(record),
      featurePath: input.featurePath,
      screenId: input.screenId,
      turnId,
      prompt: runs ? undefined : prompt,
      message: `已派发重画请求（${turnId.slice(0, 8)}）`,
    }
  })
}

async function saveRedraw(
  productReal: string,
  map: JsonRecord,
  screen: string,
  featurePath: string,
  check?: () => void,
) {
  const record = map[screen] as JsonRecord
  const base = featurePath + '/runs/1-define/'
  if (typeof record.turnId !== 'string' || !/^[a-f0-9]{32}$/.test(record.turnId))
    throw Error('重画任务标识无效')
  await saveProductRecords(
    productReal,
    [
      [base + 'tasks/' + record.turnId + '.json', { ...record, screen, featurePath }],
      [base + 'redraw.json', map],
    ],
    check,
  )
}

export async function reportProductRedraw(
  runs: ProductRuns,
  binding: ProductBinding,
  report: { turnId: string; status: '已完成' | '执行失败'; detail: string },
  signal?: AbortSignal,
) {
  const { workspacePath, featurePath, screenId, jobId } = binding
  if (binding.kind !== 'redraw' || !screenId || jobId !== report.turnId)
    throw Error('重画任务不匹配')
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  if (productReal !== binding.productReal) throw Error('项目路径已变化')
  return runs.withReportLock(binding, featureReal, signal, async () => {
    const map = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'redraw.json')
    const job = map[screenId]
    if (!isRecord(job) || job.turnId !== jobId || job.state !== 'running')
      throw Error('重画任务未在运行')
    const check = () => runs.assertReport(binding, job)
    check()
    const { status, detail } = report
    let artifact
    if (status === '已完成') {
      const source = await readDesignSource(featureReal, screenId, false)
      if (!source.spec || !source.html?.trim() || sha256Text(source.html) === job.beforeDigest)
        throw Error('未检测到更新后的有效样稿')
      artifact = {
        path: featurePath + '/mockups/' + screenId + '.html',
        digest: sha256Text(source.html),
      }
    }
    map[screenId] = {
      ...job,
      state: status,
      detail,
      artifact,
      reportedAt: new Date().toISOString(),
    }
    await saveRedraw(productReal, map, screenId, featurePath, check)
    return { turnId: jobId, status, artifact }
  })
}
