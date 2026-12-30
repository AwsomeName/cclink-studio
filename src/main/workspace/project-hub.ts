import { createHash } from 'node:crypto'
import { receiptSchema, type HomeReceipt } from '../../shared/project-home-v2'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { constants } from 'node:fs'
import {
  hubRepo,
  hubChange,
  hubRegistry,
  hubCatalog,
  type HubCatalog,
  type HubOverview,
  type HubPost,
} from '../../shared/project-hub'

export const MAX_FILE = 512 * 1024
const daily = /^reports\/[a-z][a-z0-9-]*\/(\d{4}-\d{2}-\d{2})\.md$/
export function reportWindowStart(today: string) {
  return new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10)
}
export const REGISTRY = 'projects/registry.json'
export const BOARD = 'projects/board.json'
const POST_FILE = 'publishing/发布记录.csv'
const ROOTS = [
  'templates',
  'examples',
  'tools',
  'products',
  'changes',
  'journals',
  'publishing',
  'contracts',
  'knowledge',
  'reports',
]
const validChange = /^changes\/CHG-\d{8}-\d{3}\.json$/
const safeName = (p: string) =>
  p.length <= 512 &&
  p
    .split('/')
    .every((segment) => segment && !segment.startsWith('.') && !/[\\\x00-\x1f]/.test(segment))
export function knownFile(path: string): boolean {
  return (
    safeName(path) &&
    (path === REGISTRY ||
      path === BOARD ||
      /^projects\/[a-z][a-z0-9-]*\/.+\.(md|json|pdf|png|jpe?g)$/i.test(path) ||
      path === 'README.md' ||
      path === 'AGENTS.md' ||
      /^tools\/[a-z0-9_-]+\.py$/i.test(path) ||
      path === POST_FILE ||
      (ROOTS.includes(path.split('/')[0]) &&
        /\.(md|json|png|jpg|jpeg|pdf|mp4|webp|docx|csv|html|svg)$/i.test(path)))
  )
}

export interface HubFile {
  path: string
  size: number
  sha?: string
}
const homeFile = /^projects\/[^/]+\/STUDIO_HOME\.(md|receipt\.json)$/
const statusFile = /^(?:products|projects)\/[^/]+\/status\.json$/
const profileReadme = /^(?:products|projects)\/[^/]+\/README\.md$/

// Both transports select from the same bounded, allowlisted file inventory.
// Reference strings affect ordering only, never which paths are allowed.
export async function loadHubText(
  files: HubFile[],
  issues: string[],
  texts: Map<string, string>,
  load: (batch: HubFile[]) => Promise<void>,
) {
  const budget = { core: 9 * 1024 * 1024, reports: 6 * 1024 * 1024 }
  const today = new Date().toLocaleDateString('sv-SE')
  const start = reportWindowStart(today)
  function recent(path: string) {
    const day = daily.exec(path)?.[1]
    return !day || (day >= start && day <= today)
  }
  const candidates = files.filter(
    (f) =>
      recent(f.path) &&
      knownFile(f.path) &&
      (f.path === POST_FILE || /\.(md|json)$/i.test(f.path)) &&
      !f.path.startsWith('publishing/发布记录附件/') &&
      (!f.path.startsWith('changes/') || validChange.test(f.path)),
  )
  const primary = (p: string) =>
    p === REGISTRY || p === BOARD || homeFile.test(p) || statusFile.test(p)
  const refs = new Set<string>()
  const rank = (p: string) =>
    p === REGISTRY || p === BOARD
      ? 0
      : homeFile.test(p) || statusFile.test(p)
        ? 1
        : profileReadme.test(p) || p === 'publishing/README.md'
          ? 2
          : refs.has(p)
            ? 3
            : validChange.test(p)
              ? 4
              : p === BOARD
                ? 5
                : p.startsWith('reports/')
                  ? 6
                  : 7
  async function batch(first: boolean) {
    const selected: HubFile[] = []
    for (const f of candidates
      .filter((f) => primary(f.path) === first)
      .sort((a, b) => rank(a.path) - rank(b.path) || b.path.localeCompare(a.path))) {
      const group =
        daily.test(f.path) || /^reports\/[^/]+\/latest\.json$/.test(f.path) ? 'reports' : 'core'
      if (f.size > MAX_FILE || f.size > budget[group]) {
        issues.push(f.path + ' 超出预览限制')
        continue
      }
      budget[group] -= f.size
      selected.push(f)
    }
    if (selected.length) await load(selected)
  }
  await batch(true)
  for (const [path, body] of texts) {
    if (!statusFile.test(path)) continue
    try {
      JSON.parse(body, (key, value) => {
        if ((key === 'evidence' || key === 'links') && Array.isArray(value))
          for (const ref of value) if (typeof ref === 'string') refs.add(ref)
        if (key === 'change' && typeof value === 'string') refs.add('changes/' + value + '.json')
        if (key === 'contract' && typeof value === 'string') refs.add(value)
        return value
      })
    } catch {
      /* Profile parsing reports malformed documents in the renderer. */
    }
  }
  await batch(false)
}

// Quoted commas, line breaks and escaped quotes occur in historical publication records.
export function readPosts(text: string): HubPost[] {
  const rows: string[][] = []
  let row: string[] = [],
    value = '',
    quoted = false
  const raw = text.replace(/^\uFEFF/, '') + '\n'
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '"') {
      if (quoted && raw[i + 1] === '"') {
        value += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(value.replace(/\r$/, ''))
      value = ''
      if (c === '\n') {
        if (row.length > 1) rows.push(row)
        row = []
      }
    } else value += c
    if (rows.length > 5001 || row.length > 64) throw Error()
  }
  const header = rows.shift()
  const keys = ['文章', '平台', '结果', '最后记录时间', '原稿路径', '结果链接']
  const idx = keys.map((key) => header?.indexOf(key) ?? -1)
  if (quoted || idx.slice(0, 5).some((i) => i < 0)) throw Error()
  return rows.map((fields) => {
    const [article, platform, result, time, path, link] = idx.map((i) => fields[i] ?? '')
    return {
      article,
      platform,
      result,
      time,
      path,
      ...(/^https:\/\/[^/?#@\s]+\/[^?#\s]*$/.test(link) ? { link } : {}),
    }
  })
}
// Recheck receipts even when restoring a cached snapshot. Never accept an
// evidence inventory for different bytes, another project or a different repo.
export function withHomeReceipts(data: HubOverview): HubOverview {
  const receipts: Record<string, HomeReceipt> = {}
  for (const p of data.projects) {
    const base = 'projects/' + p.id + '/STUDIO_HOME'
    if (!data.files.includes(base + '.receipt.json')) continue
    const body = data.documents[base + '.md']
    try {
      const receipt = receiptSchema.parse(JSON.parse(data.documents[base + '.receipt.json']))
      if (
        !body ||
        receipt.project !== p.id ||
        receipt.repo !== p.repo ||
        createHash('sha256').update(body).digest('hex') !== receipt.sha256
      )
        throw Error()
      receipts[p.id] = receipt
    } catch {
      const issue = base + '.md 汇报回执未通过原文或归属核对'
      if (!data.issues.includes(issue)) data.issues.push(issue)
    }
  }
  return Object.keys(receipts).length ? { ...data, homeReceipts: receipts } : data
}
export function parseHub(
  directory: string,
  files: HubFile[],
  texts: Map<string, string>,
  issues: string[],
  repository?: string,
  revision?: string,
): HubOverview {
  const { projects } = hubRegistry.parse(JSON.parse(texts.get(REGISTRY) ?? ''))
  const ids = new Set(projects.map((p) => p.id))
  if (ids.size !== projects.length) throw Error('项目 ID 重复')
  const applies = (profile: HubCatalog) =>
    repository
      ? profile.repository.toLowerCase() === repository.toLowerCase()
      : projects.some((p) => p.repo === profile.repository)
  let catalog: HubCatalog | undefined
  const changes: HubOverview['changes'] = []
  let posts: HubPost[] = []
  const documents: Record<string, string> = {}
  for (const [path, text] of texts) {
    try {
      if (path === BOARD) {
        const profile = hubCatalog.parse(JSON.parse(text))
        if (!applies(profile)) throw Error()
        catalog = profile
      } else if (path === POST_FILE) posts = readPosts(text)
      else if (validChange.test(path)) {
        const c = hubChange.parse(JSON.parse(text))
        if (
          path !== 'changes/' + c.id + '.json' ||
          !c.projects.includes(c.owner) ||
          c.projects.some((k) => !ids.has(k)) ||
          new Set(c.projects).size !== c.projects.length ||
          Object.keys(c.evidence).some((k) => !c.projects.includes(k))
        )
          throw Error()
        changes.push(c)
      }
      if (knownFile(path)) documents[path] = text
    } catch {
      issues.push(path + ' 格式或项目引用无效')
    }
  }
  changes.sort((a, b) => b.id.localeCompare(a.id))
  return withHomeReceipts({
    readerVersion: 5,
    directory,
    repository,
    revision,
    catalog,
    readAt: Date.now(),
    projects,
    changes,
    issues,
    files: files.map((f) => f.path).filter(knownFile),
    documents,
    posts,
  })
}

export async function safeBuffer(path: string, limit: number) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > limit || (await realpath(path)) !== path) throw Error()
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const actual = await handle.stat()
    if (
      !actual.isFile() ||
      actual.dev !== info.dev ||
      actual.ino !== info.ino ||
      actual.size !== info.size
    )
      throw Error()
    const b = Buffer.alloc(info.size + 1)
    if ((await handle.read(b, 0, b.length, 0)).bytesRead !== info.size) throw Error()
    return b.subarray(0, info.size)
  } finally {
    await handle.close()
  }
}
async function safeRead(path: string) {
  return (await safeBuffer(path, MAX_FILE)).toString('utf8')
}
export const MAX_IMAGE = 8 * 1024 * 1024
export async function localHubImage(root: string, path: string) {
  if (!knownFile(path) || !/\.(png|jpe?g|webp)$/i.test(path)) return null
  return safeBuffer(join(root, path), MAX_IMAGE)
}
export async function readHubBinding(userData: string): Promise<string | undefined> {
  try {
    // Legacy local preferences can identify the Hub, never populate its data.
    return hubRepo.parse(
      JSON.parse(await safeRead(join(userData, 'project-board.json'))).repository,
    )
  } catch {
    return undefined
  }
}
export async function readHubOverview(directory: string): Promise<HubOverview> {
  const root = await realpath(directory)
  const projectsDir = join(root, 'projects')
  if (
    root !== directory ||
    !(await lstat(projectsDir)).isDirectory() ||
    (await realpath(projectsDir)) !== projectsDir
  )
    throw Error('目录不可用')
  const files: HubFile[] = [],
    issues: string[] = []
  async function visit(rel: string, depth: number): Promise<void> {
    const dir = join(root, rel)
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) throw Error()
    for await (const entry of await opendir(dir)) {
      const path = rel ? rel + '/' + entry.name : entry.name
      if (!safeName(path)) continue
      if (
        entry.isDirectory() &&
        depth < 7 &&
        (rel || ROOTS.includes(path) || path === 'projects')
      ) {
        await visit(path, depth + 1).catch(() => issues.push(path + ' 目录不可用'))
      } else if (knownFile(path)) {
        if (!entry.isFile()) {
          issues.push(path + ' 不是普通文件')
          continue
        }
        const info = await lstat(join(root, path)).catch(() => null)
        if (info?.isFile()) files.push({ path, size: info.size })
        else issues.push(path + ' 读取失败')
      }
    }
  }
  await visit('', 0)
  const texts = new Map<string, string>()
  await loadHubText(files, issues, texts, async (work) => {
    for (const { path } of work) {
      try {
        texts.set(path, await safeRead(join(root, path)))
      } catch {
        issues.push(path + ' 读取失败')
      }
    }
  })
  return parseHub(root, files, texts, issues)
}
