import { readdir } from 'node:fs/promises'
import { basename } from 'node:path'
import { productSignoffSchema, type ProductSignoff } from '../../shared/app-development'
import { fingerprint } from './product-digest'
import {
  isRecord,
  readJsonFileStrict,
  readRegularTextStrict,
  resolveSafeSubdir,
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
function legacySignoffs(state: JsonRecord, featureId: string) {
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
  feature: string,
  featureId: string,
  state: JsonRecord,
  issues: string[],
) {
  const history = new Map(legacySignoffs(state, featureId).map((r) => [r.signoffId, r]))
  const dir = await resolveSafeSubdir(feature, directory, false)
  if (dir)
    for (const file of await readdir(dir)) {
      if (!file.endsWith('.json') || file.startsWith('.')) continue
      try {
        const record = productSignoffSchema.parse(
          await readJsonFileStrict(feature, directory, file),
        )
        const id = file.slice(0, -5)
        if (record.featureId !== featureId || (record.signoffId && record.signoffId !== id))
          throw Error()
        history.set(id, record)
      } catch {
        issues.push('签收归档无法核验：' + file)
      }
    }
  return [...history.values()].sort((a, b) => b.signedAt.localeCompare(a.signedAt))
}
