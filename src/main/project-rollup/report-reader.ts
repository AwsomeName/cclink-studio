import { reportParts, reportImage, type Photo } from './rollup-images'
import { reportMedia } from '../daily-report/report-media'
import { realpath, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { hubRegistry } from '../../shared/project-hub'
import type { ConsumedReport } from '../../shared/project-rollup'
import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'
import {
  MAX_FILE,
  MAX_IMAGE,
  REGISTRY,
  reportWindowStart,
  safeBuffer,
} from '../workspace/project-hub'
import type { ReportFile, Snapshot } from './hub-mirror'
import { localProfiles } from './rollup-synthesis'
import { hash } from './rollup-document'
import type { JournalDocuments } from '../workspace/hub-journal-markdown'

const daily = /^reports\/([^/]+)\/(\d{4}-\d{2}-\d{2})\.md$/
const asset = /^assets\/\d{4}-(?:0[1-9]|1[012])\/[^/\\\s\x00-\x1f]+\.(jpg|png)$/
const decode = (data: Buffer) => new TextDecoder('utf8', { fatal: true }).decode(data)
export async function localSnapshot(
  root: string,
  today: string,
  signal: AbortSignal,
): Promise<Snapshot> {
  const files: ReportFile[] = [],
    branches: Snapshot['branches'] = []
  const projects = hubRegistry.parse(
    JSON.parse(decode(await safeBuffer(join(root, REGISTRY), MAX_FILE))),
  ).projects
  for (const { id: projectId } of projects) {
    signal.throwIfAborted()
    const prefix = 'reports/' + projectId + '/'
    const dir = join(root, 'reports', projectId)
    try {
      if (
        (await realpath(dir).catch((e) => {
          if (e.code === 'ENOENT') return dir
          throw e
        })) !== dir
      )
        throw Error()
      const names = await readdir(dir).catch((e) => {
        if (e.code === 'ENOENT') return []
        throw e
      })
      if (!names.length) continue
      const batch: ReportFile[] = []
      for (const name of names) {
        const path = prefix + name
        const date = daily.exec(path)?.[2]
        if (name !== 'latest.json' && (!date || date > today)) continue
        const read = () => safeBuffer(join(root, path), MAX_FILE)
        if (!date || date < reportWindowStart(today)) batch.push({ path, blob: '', read })
        else {
          const bytes = await read()
          batch.push({ path, blob: hash(bytes), read: async () => bytes })
        }
      }
      files.push(...batch)
      branches.push({ projectId, result: 'accepted' })
    } catch {
      branches.push({ projectId, result: 'rejected', reason: '目录或文件不可安全读取' })
    }
  }
  return {
    profiles: await localProfiles(root, signal),
    files,
    branches,
    archive: 'not-applicable',
    snapshotAt: Date.now(),
  }
}
export function recent(snapshot: Snapshot, today: string) {
  return snapshot.files
    .flatMap((file) => {
      const [, projectId, reportDate] = daily.exec(file.path) ?? []
      return reportDate &&
        reportDate >= reportWindowStart(today) &&
        reportDate <= today &&
        z.iso.date().safeParse(reportDate).success
        ? [{ projectId, reportDate, file }]
        : []
    })
    .sort((a, b) => b.reportDate.localeCompare(a.reportDate))
}
export function unconsumed(snapshot: Snapshot, today: string, ledger: ConsumedReport[]) {
  const seen = new Set<string>()
  return recent(snapshot, today).filter(({ projectId, reportDate, file }) => {
    const prior = ledger.filter((x) => x.projectId === projectId)
    if (!prior.length && seen.has(projectId)) return false
    seen.add(projectId)
    return !prior.some((x) => x.reportDate === reportDate && x.blob === file.blob)
  })
}
export type Report = {
  projectId: string
  reportDate: string
  file: ReportFile
  body: string
  formalBody?: string
  receipt?: string
  images: string[]
}
export async function readReports(
  snapshot: Snapshot,
  selected: ReturnType<typeof recent>,
  today: string,
  docs: JournalDocuments,
  check: () => void,
  local?: string,
) {
  const files = new Map(snapshot.files.map((f) => [f.path, f]))
  const reports: Report[] = []
  const issues: string[] = []
  const photos = new Map<string, Photo>(),
    testPaths = new Set<string>()
  const media = reportMedia()
  // Older reports are background, never late arrivals. Fall back through older
  // versions if a project's latest document is blank, unsafe or unavailable.
  const older = snapshot.files
    .flatMap((file) => {
      const [, projectId, reportDate] = daily.exec(file.path) ?? []
      return reportDate &&
        reportDate < reportWindowStart(today) &&
        z.iso.date().safeParse(reportDate).success
        ? [{ projectId, reportDate, file }]
        : []
    })
    .sort((a, b) => b.reportDate.localeCompare(a.reportDate))
  for (const report of [...selected, ...older]) {
    if (
      report.reportDate < reportWindowStart(today) &&
      reports.some((r) => r.projectId === report.projectId)
    )
      continue
    check()
    const { projectId, file, reportDate } = report
    const branch = snapshot.branches.find((b) => b.projectId === projectId)!
    const prefix = 'reports/' + projectId + '/'
    const latest = files.get(prefix + 'latest.json')
    let receipt: string | undefined
    try {
      if (latest) {
        const data = decode(await latest.read())
        if (!hasActualDocumentSecret(data) && data.length <= 32000)
          receipt = JSON.stringify(z.record(z.string(), z.unknown()).parse(JSON.parse(data)))
      }
    } catch {
      /* Optional receipt. */
    }
    branch.receipt = receipt
    branch.reportDate ??= reportDate
    const body = await file
      .read()
      .then(decode)
      .catch(() => '')
    if (!body.trim() || hasActualDocumentSecret(body)) {
      branch.reason = file.path + ' 内容不可读、为空或含敏感信息，已跳过'
      branch.synthesisFailed = true
      issues.push(branch.reason)
      continue
    }
    const images: string[] = []
    const meta = receipt ? JSON.parse(receipt) : {}
    const parts = reportParts(
      body,
      meta.projectId === projectId && meta.reportDate === reportDate && meta.reportKind === 'test',
    )
    const formalBody = parts
      .filter(
        (x) =>
          !x.test && !(parts.length > 1 && /^# [a-z0-9-]+ · [0-9-]+ 至 [0-9-]+$/.test(x.plain)),
      )
      .map((x) => x.plain)
      .join('\n')
    for (const part of parts)
      for (const match of part.text.matchAll(reportImage)) {
        const name = match[2]
        try {
          check()
          const ext = asset.exec(name)?.[1]
          if (!ext) throw Error()
          const data = local
            ? await safeBuffer(join(local, prefix, name), MAX_IMAGE)
            : await files.get(prefix + name)?.read()
          if (
            !data ||
            data.length > MAX_IMAGE ||
            !(ext === 'png'
              ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
              : data.subarray(0, 3).toString('hex') === 'ffd8ff')
          )
            throw Error()
          const saved = await docs.saveAsset(data, ext, check)
          if (!images.includes(saved)) images.push(saved)
          if (part.test || media.decorative(name) || media.decorative(match[1])) {
            testPaths.add(saved)
            ;(branch.imageReasons ??= {})[saved] = '测试附件或装饰图，仅留证据'
          } else if (!photos.has(saved) && photos.size < 32) {
            photos.set(saved, {
              path: saved,
              projectId,
              context: part.plain.slice(Math.max(0, match.index - 720), match.index + 260),
              bytes: data,
            })
          }
        } catch {
          check()
          issues.push(file.path + ' 有图片无效或无法保存，已省略')
        }
      }
    branch.images = [...new Set([...(branch.images ?? []), ...images])]
    if (!file.blob) file.blob = hash(body)
    reports.push({ ...report, body, formalBody, receipt, images })
  }
  return {
    reports,
    issues,
    testPaths,
    photos: [...photos.values()].filter((p) => !testPaths.has(p.path)),
  }
}
