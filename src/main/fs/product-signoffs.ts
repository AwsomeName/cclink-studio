import type { EvidenceReader } from './product-iterate-service'
import { basename } from 'node:path'
import { productSignoffSchema, type ProductSignoff } from '../../shared/app-development'
import { fingerprint } from './product-digest'
import {
  isRecord,
  readJsonFileStrict,
  readRegularTextStrict,
  parseStrictYamlRecord,
  type JsonRecord,
} from './product-fs-guard'
import type { ProductTreeChange } from './product-tree-change'

const directory = ['runs', '4-iterate', 'signoffs']
export const signoffPath = (featurePath: string, id: string) =>
  [featurePath, ...directory, id + '.json'].join('/')

// 只移除当前指针。定稿、用例变动和产品重开共用此规则。
export function clearCaseSignoffs(iterateState: JsonRecord, changed: Set<string>) {
  if (!changed.size) return
  const iterate = { ...iterateState }
  let dirty = 'final' in iterate || 'finalMeta' in iterate
  for (const field of ['confirmed', 'screenSignoffs']) {
    const prev = iterate[field]
    if (!isRecord(prev)) continue
    const next = { ...prev }
    for (const sid of changed) {
      if (Object.hasOwn(next, sid)) dirty = true
      delete next[sid]
    }
    iterate[field] = next
  }
  if (!dirty) return
  delete iterate.final
  delete iterate.finalMeta
  return iterate
}

export function signoffEvidence(page: JsonRecord) {
  const {
    screenId,
    productRound,
    digestVersion,
    designDigest,
    devRevision,
    casesDigest,
    revision,
  } = page
  return { screenId, productRound, digestVersion, designDigest, devRevision, casesDigest, revision }
}

// 5A 只在活跃指针里保存完整单页证据。只读时直接投影，第一次写回时在同一日志中补归档。
function legacySignoffs(state: JsonRecord, featureId: string, strict = false) {
  const pages = Object.values(isRecord(state.screenSignoffs) ? state.screenSignoffs : {}).filter(
    isRecord,
  )
  const records: ProductSignoff[] = []
  const add = (mark: JsonRecord, page?: JsonRecord) => {
    if (mark.signoffId) return
    const testedBuild = mark.testedBuild ?? state.testedBuild
    const scope = page ? { kind: 'screen', screenId: page.screenId } : { kind: 'feature' }
    const screens = (page ? [page] : pages).map(signoffEvidence)
    const record = productSignoffSchema.safeParse({
      schemaVersion: 1,
      featureId,
      scope,
      screens,
      signer: 'user',
      signoffId: 'legacy-' + fingerprint([featureId, scope, mark.revision, mark.signedAt]),
      productRound: mark.productRound,
      revision: mark.revision,
      signedAt: mark.signedAt,
      note: mark.note,
      testedBuild,
      devRevision: mark.devRevision,
      designDigest:
        page?.designDigest ?? fingerprint(screens.map((s) => [s.screenId, s.designDigest])),
      apkSha256:
        typeof testedBuild === 'string' && /^[a-f0-9]{64}$/i.test(testedBuild)
          ? testedBuild
          : undefined,
      appVersion: testedBuild === state.testedBuild ? state.appVersion : undefined,
    })
    if (record.success) records.push(record.data)
    else if (strict) throw Error('runs/4-iterate/screens.json 旧版签收记录无法核验')
  }
  for (const page of pages) add(page, page)
  if (state.final && isRecord(state.finalMeta)) add(state.finalMeta)
  return records
}

export async function preserveLegacySignoffs(
  change: ProductTreeChange,
  feature: string,
  path: string,
) {
  const state = await readJsonFileStrict(feature, ['runs', '4-iterate'], 'screens.json')
  if (
    !isRecord(state.screenSignoffs) ||
    (Object.values(state.screenSignoffs).every((p) => !isRecord(p) || p.signoffId) &&
      (!isRecord(state.finalMeta) || state.finalMeta.signoffId))
  )
    return
  const source =
    (await readRegularTextStrict(feature, [], 'node.yaml')) ??
    (await readRegularTextStrict(feature, [], 'feature.yaml'))
  const id = source && parseStrictYamlRecord(source, '功能定义').id
  for (const record of legacySignoffs(
    state,
    typeof id === 'string' && id.trim() ? id.trim() : basename(feature),
  )) {
    const file = signoffPath(path, record.signoffId!)
    if (!(await change.exists(file)))
      await change.write(file, JSON.stringify(record, null, 2) + '\n')
  }
}

export async function readSignoffs(
  reader: EvidenceReader,
  featureId: string,
  state: JsonRecord,
  issues: string[],
) {
  const strict = reader.requireValidRecords
  const history = new Map(legacySignoffs(state, featureId, strict).map((r) => [r.signoffId, r]))
  for (const file of await reader.list(directory, 'file')) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue
    const text = await reader.read(directory, file)
    try {
      const record = productSignoffSchema.parse(JSON.parse(text ?? ''))
      const id = file.slice(0, -5)
      if (record.featureId !== featureId || (record.signoffId && record.signoffId !== id))
        throw Error()
      if (
        strict &&
        record.scope.kind === 'screen' &&
        (record.screens.length !== 1 || record.screens[0].screenId !== record.scope.screenId)
      )
        throw Error()
      history.set(id, record)
    } catch {
      if (strict) throw Error('签收归档无法核验：' + file)
      issues.push('签收归档无法核验：' + file)
    }
  }
  if (strict) {
    const check = (mark: unknown, screen?: string) => {
      if (!isRecord(mark)) throw Error('runs/4-iterate/screens.json 签收记录格式无效')
      if (mark.signoffId === undefined) return
      const archive = typeof mark.signoffId === 'string' && history.get(mark.signoffId)
      if (
        !archive ||
        (screen === undefined
          ? archive.scope.kind !== 'feature'
          : archive.scope.kind !== 'screen' || archive.scope.screenId !== screen)
      )
        throw Error('runs/4-iterate/screens.json 签收记录与归档不一致')
    }
    if (state.screenSignoffs !== undefined) {
      if (!isRecord(state.screenSignoffs))
        throw Error('runs/4-iterate/screens.json 画面签收记录格式无效')
      for (const [id, mark] of Object.entries(state.screenSignoffs)) check(mark, id)
    }
    if (state.final && state.finalMeta !== undefined) check(state.finalMeta)
  }
  return [...history.values()].sort((a, b) => b.signedAt.localeCompare(a.signedAt))
}
