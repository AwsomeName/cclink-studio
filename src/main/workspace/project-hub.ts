import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { constants } from 'node:fs'
import {
  hubChange,
  hubRegistry,
  hubCatalog,
  type HubCatalog,
  type HubOverview,
  type HubPost,
} from '../../shared/project-hub'

export const MAX_FILE = 512 * 1024
const MAX_BYTES = 8 * 1024 * 1024
export const REGISTRY = 'projects/registry.json'
export const BOARD = 'projects/board.json'
const POST_FILE = 'publishing/发布记录.csv'
const ROOTS = ['products', 'changes', 'journals', 'publishing', 'contracts', 'knowledge', 'reports']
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
      path === POST_FILE ||
      (ROOTS.includes(path.split('/')[0]) &&
        /\.(md|json|png|jpg|jpeg|pdf|mp4|webp|docx|csv)$/i.test(path)))
  )
}

export interface HubFile {
  path: string
  size: number
  sha?: string
}
export function selectText(files: HubFile[], issues: string[]): HubFile[] {
  let budget = MAX_BYTES
  const rank = (p: string) =>
    p === REGISTRY
      ? 0
      : p === BOARD
        ? 1
        : /^(?:products|projects)\/[^/]+\/status\.json$/.test(p)
          ? 2
          : validChange.test(p)
            ? 2
            : p === POST_FILE
              ? 3
              : p.endsWith('/研发记录.md')
                ? 4
                : p.startsWith('contracts/')
                  ? 5
                  : p.startsWith('knowledge/')
                    ? 8
                    : 6
  const selected: HubFile[] = []
  for (const f of files
    .filter(
      (f) =>
        knownFile(f.path) &&
        (f.path === POST_FILE || /\.(md|json)$/i.test(f.path)) &&
        !f.path.startsWith('publishing/发布记录附件/') &&
        (!f.path.startsWith('changes/') || validChange.test(f.path)),
    )
    .sort((a, b) => rank(a.path) - rank(b.path) || b.path.localeCompare(a.path))) {
    if (f.size > MAX_FILE || f.size > budget || selected.length >= 500) {
      if (issues.length < 50) issues.push(f.path + ' 超出预览限制')
      continue
    }
    budget -= f.size
    selected.push(f)
  }
  return selected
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
export function parseHub(
  directory: string,
  files: HubFile[],
  texts: Map<string, string>,
  issues: string[],
  preset?: HubCatalog,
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
  let catalog = preset && applies(preset) ? preset : undefined
  const changes: HubOverview['changes'] = []
  let posts: HubPost[] = []
  const documents: Record<string, string> = {}
  for (const [path, text] of texts) {
    try {
      if (path === BOARD) {
        const profile = hubCatalog.parse(JSON.parse(text))
        if (!applies(profile)) throw Error()
        catalog = {
          ...profile,
          cards: profile.cards.map(({ reference: _ignored, ...card }) => {
            const reference = catalog?.cards.find((c) => c.id === card.id)?.reference
            return { ...card, reference }
          }),
        }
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
      } else if (knownFile(path)) documents[path] = text
    } catch {
      issues.push(path + ' 格式或项目引用无效')
    }
  }
  changes.sort((a, b) => b.id.localeCompare(a.id))
  return {
    readerVersion: 2,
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
    histories: {},
  }
}

async function safeRead(path: string): Promise<string> {
  const info = await lstat(path)
  if (!info.isFile() || info.size > MAX_FILE || (await realpath(path)) !== path) throw Error()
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
    return b.toString('utf8', 0, info.size)
  } finally {
    await handle.close()
  }
}
export async function readHubPreset(userData: string): Promise<HubCatalog | undefined> {
  try {
    return hubCatalog.parse(JSON.parse(await safeRead(join(userData, 'project-board.json'))))
  } catch {
    return undefined
  }
}
export async function readHubOverview(
  directory: string,
  preset?: HubCatalog,
): Promise<HubOverview> {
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
  let left = 6000
  async function visit(rel: string, depth: number): Promise<void> {
    const dir = join(root, rel)
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) throw Error()
    for await (const entry of await opendir(dir)) {
      if (--left < 0) break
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
  if (left < 0) issues.push('目录扫描达到上限，资料可能不完整')
  const texts = new Map<string, string>()
  for (const { path } of selectText(files, issues)) {
    try {
      texts.set(path, await safeRead(join(root, path)))
    } catch {
      issues.push(path + ' 读取失败')
    }
  }
  return parseHub(root, files, texts, issues, preset)
}
