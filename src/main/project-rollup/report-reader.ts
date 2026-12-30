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
        if (name !== 'latest.json' && (!date || date > today || date < reportWindowStart(today)))
          continue
        const bytes = await safeBuffer(join(root, path), MAX_FILE).catch((e) => {
          if (name !== 'latest.json') throw e
        })
        if (bytes) batch.push({ path, blob: hash(bytes), read: async () => bytes })
      }
      files.push(...batch)
      branches.push({ projectId, result: 'accepted' })
    } catch {
      branches.push({ projectId, result: 'rejected', reason: '目录或文件不可安全读取' })
    }
  }
  return { files, branches, archive: 'not-applicable', snapshotAt: Date.now() }
}
export function recent(snapshot: Snapshot, today: string) {
  const start = reportWindowStart(today)
  return snapshot.files
    .flatMap((file) => {
      const [, projectId, reportDate] = daily.exec(file.path) ?? []
      return reportDate &&
        reportDate >= start &&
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
  receipt?: string
  images: string[]
}
export async function readReports(
  snapshot: Snapshot,
  selected: ReturnType<typeof recent>,
  docs: JournalDocuments,
  check: () => void,
  local?: string,
) {
  const files = new Map(snapshot.files.map((f) => [f.path, f]))
  const reports: Report[] = []
  const issues: string[] = []
  for (const report of selected) {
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
    if (!body.trim() || hasActualDocumentSecret(body) || body.length > 48000) {
      branch.reason = file.path + ' 内容为空、过长或含敏感信息，已跳过'
      branch.synthesisFailed = true
      issues.push(branch.reason)
      continue
    }
    const images: string[] = []
    for (const match of body.matchAll(/!\[([^\]\n]*)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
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
      } catch {
        check()
        issues.push(file.path + ' 有图片无效或无法保存，已省略')
      }
    }
    branch.images = [...new Set([...(branch.images ?? []), ...images])]
    reports.push({ ...report, body, receipt, images })
  }
  return { reports, issues }
}
