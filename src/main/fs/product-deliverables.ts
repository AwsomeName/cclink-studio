import { readdir } from 'node:fs/promises'
import { designDigest, fingerprint, mockupDigest, sha256Text } from './product-digest'
import {
  assertSafeScreenId,
  fileExistsSafe,
  isRecord,
  parseStrictYamlRecord,
  readRegularTextStrict,
  resolveSafeSubdir,
  type JsonRecord,
} from './product-fs-guard'

export const RESERVED = new Set([
  'screens',
  'scenes',
  'mockups',
  'rounds',
  'approvals',
  'dispatches',
  'cases',
  'decisions',
  'batches',
  'signoffs',
  'runs',
  'stations',
])

export const MAX_DEPTH = 16
export const DEV_DONE = new Set(['已完成', '已完成（原有实现）'])

export function normalizeJobStatus(job: JsonRecord): string {
  const status = typeof job.status === 'string' ? job.status : '未开始'
  const detail = typeof job.detail === 'string' ? job.detail : ''
  if (status === '需你定' && !('canResumeDraft' in job) && detail.includes('命令执行失败')) {
    return '执行失败'
  }
  return status
}

export function sortedDevelopJobs(jobsRecord: JsonRecord) {
  return Object.entries(jobsRecord)
    .filter((entry): entry is [string, JsonRecord] => isRecord(entry[1]))
    .sort((a, b) => {
      const ao = typeof a[1].order === 'number' ? a[1].order : 0
      const bo = typeof b[1].order === 'number' ? b[1].order : 0
      return ao - bo
    })
}

export function getLatestJobByScreen(
  jobsRecord: JsonRecord,
  sorted = sortedDevelopJobs(jobsRecord),
) {
  const latest = new Map<string, LatestJob>()
  for (const [jobId, job] of sorted) {
    const jobScreens = isRecord(job.screens) ? job.screens : {}
    for (const [sid, baseline] of Object.entries(jobScreens)) {
      if (typeof baseline === 'string') {
        latest.set(sid, { jobId, job, baseline })
      }
    }
  }
  return latest
}

export function deliverableIds(node: JsonRecord, screens: string[], scenes: string[]) {
  const declared = Array.isArray(node.screens)
    ? node.screens.flatMap((s) => (typeof s === 'string' && s.trim() ? [s.trim()] : []))
    : []
  return [...new Set([...(declared.length ? declared : screens), ...scenes])]
}

export function validScene(spec: JsonRecord, id: string) {
  return (
    typeof spec.id === 'string' &&
    spec.id === id &&
    id.length <= 200 &&
    (spec.kind === undefined || spec.kind === 'scene') &&
    (spec.schemaVersion === undefined || spec.schemaVersion === 1) &&
    [spec.description, spec.summary].every((v) => v == null || typeof v === 'string')
  )
}

export async function discoverDeliverables(feature: string, node: JsonRecord) {
  const list = async (name: string) => {
    const dir = await resolveSafeSubdir(feature, [name], false)
    if (!dir) return []
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter(
        (e) =>
          e.isFile() &&
          !e.name.startsWith('.') &&
          e.name !== 'node.yaml' &&
          e.name.endsWith('.yaml') &&
          !e.name.endsWith('.b.yaml'),
      )
      .map((e) => e.name.slice(0, -5))
      .sort()
  }
  const screens = await list('screens')
  const scenes = new Set<string>()
  for (const id of await list('scenes')) {
    const text = await readRegularTextStrict(feature, ['scenes'], id + '.yaml')
    if (!text) continue
    try {
      if (!validScene(parseStrictYamlRecord(text, id), id)) continue
      assertSafeScreenId(id)
    } catch {
      continue
    }
    if (screens.includes(id)) throw new Error('画面和场景标识重复：' + id)
    scenes.add(id)
  }
  return { ids: deliverableIds(node, screens, [...scenes]), scenes }
}

export async function readDesignSource(feature: string, id: string, scene: boolean) {
  assertSafeScreenId(id)
  const raw = await readRegularTextStrict(feature, [scene ? 'scenes' : 'screens'], id + '.yaml')
  const spec = raw === null ? null : parseStrictYamlRecord(raw, '画面 ' + id + '.yaml')
  if (
    spec &&
    (scene
      ? !validScene(spec, id)
      : (spec.id !== undefined && spec.id !== id) ||
        (spec.kind !== undefined && spec.kind !== 'screen') ||
        (spec.schemaVersion !== undefined && spec.schemaVersion !== 1))
  )
    throw new Error('画面或场景标识与文件不符：' + id)
  const html = scene ? null : await readRegularTextStrict(feature, ['mockups'], id + '.html')
  const hasB =
    !scene &&
    ((await fileExistsSafe(feature, ['screens'], id + '.b.yaml')) ||
      (await fileExistsSafe(feature, ['mockups', 'b'], id + '.html')))
  const title =
    [spec?.title, spec?.name]
      .find((v): v is string => typeof v === 'string' && !!v.trim())
      ?.trim() || id
  return { raw, spec, html, scene, hasB, title }
}

export type DesignSource = Awaited<ReturnType<typeof readDesignSource>>
export type LatestJob = { jobId: string; job: JsonRecord; baseline: string }

export function evaluatePage(
  id: string,
  source: DesignSource,
  node: JsonRecord,
  review: JsonRecord,
  latest?: LatestJob,
) {
  const { spec, raw, html, scene, hasB } = source
  const mark = isRecord(review.screens) && isRecord(review.screens[id]) ? review.screens[id] : {}
  const answers = isRecord(review.asks) ? review.asks : {}
  const available = spec && (scene || html !== null)
  // v1 仅用于已有记录。新定稿的并发校验始终以 v2 为准。
  const checkLegacy = available && !!mark.digest && (mark.digestVersion ?? 1) === 1
  const legacy = checkLegacy ? (scene ? fingerprint(spec) : mockupDigest(html!)) : ''
  const v2 = available ? designDigest(html, spec, id, node, answers) : ''
  const version: 1 | 2 = legacy && mark.digest === legacy ? 1 : 2
  const digest = version === 1 ? legacy : v2
  const specDigest = version === 1 ? sha256Text(raw ?? '') : fingerprint(spec)
  const confirmed =
    !!digest && !hasB && mark.digest === digest && (mark.digestVersion ?? 1) === version
  const confirmation = typeof mark.confirmation === 'string' ? mark.confirmation : null
  const job = latest?.job
  const topStatus = job ? normalizeJobStatus(job) : '未开始'
  let status = topStatus
  if (
    job &&
    (DEV_DONE.has(status) || (job.reportedAt && (status === '执行失败' || status === '需你定'))) &&
    isRecord(job.outcomes) &&
    typeof job.outcomes[id] === 'string'
  )
    status = job.outcomes[id]
  const jobVersion =
    job && isRecord(job.digestVersions) ? job.digestVersions[id] : job?.digestVersion
  const stale =
    !confirmed ||
    (latest && mark.reopenedAfterJob === latest.jobId) ||
    latest?.baseline !== digest ||
    (jobVersion ?? 1) !== version ||
    (isRecord(job?.specs) && typeof job.specs[id] === 'string' && job.specs[id] !== specDigest) ||
    (isRecord(job?.confirmations) &&
      typeof job.confirmations[id] === 'string' &&
      job.confirmations[id] !== (confirmation ?? ''))
  if (DEV_DONE.has(status) && stale) status = '需重开发'
  const baseline: [string, string, string | null] = [digest, latest?.jobId ?? '', confirmation]
  const devRevision = DEV_DONE.has(status) ? fingerprint({ [id]: baseline }) : ''
  return {
    ...source,
    digest,
    version,
    v2,
    specDigest,
    confirmed,
    confirmation,
    status,
    topStatus,
    baseline,
    devRevision,
    stale,
    marked: !!mark.digest,
  }
}

export type PageState = ReturnType<typeof evaluatePage>
