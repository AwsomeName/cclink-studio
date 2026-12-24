import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { z } from 'zod'
import type { JournalNode } from '../../shared/hub-journal'
import {
  isExternalMarkdownDestination,
  rewriteMarkdownDestinations,
  splitMarkdownDestinationSuffix,
} from '../../shared/markdown-document'
import { publishNewFile } from '../fs/markdown-document-service'

export class JournalError extends Error {}
export const journalFolder = '项目进度与计划'
const limit = 24 * 1024 * 1024

const missing = (err: unknown) => {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
  throw err
}

/** Exact text (including a BOM). Links, devices and undecodable files are refused, not repaired. */
export async function readRegular(file: string) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await fd.stat()
    if (!info.isFile() || info.size > limit)
      throw new JournalError('本机记录异常，请先检查存储文件')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fd.readFile())
  } finally {
    await fd.close()
  }
}

/** Publish a complete file: `rename` replaces the target, `publishNewFile` keeps an existing one. */
export async function writeAtomic(
  file: string,
  text: string,
  check: () => void | Promise<void>,
  publish: (from: string, to: string) => Promise<unknown> = rename,
) {
  if (Buffer.byteLength(text) > limit) throw new JournalError('当日内容超过存储上限，尚未保存')
  const tmp = join(dirname(file), '.' + basename(file) + '.' + randomUUID())
  const fd = await open(tmp, 'wx', 0o600)
  try {
    try {
      await fd.writeFile(text)
      await fd.sync()
    } finally {
      await fd.close()
    }
    await check()
    await publish(tmp, file)
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}

/**
 * Daily documents of one source inside the project management workspace. The editor owns every
 * later change: this class only reads them and creates a day that does not exist yet.
 */
export class JournalDocuments {
  private constructor(
    private readonly workspace: string,
    private readonly source: string,
  ) {}

  static async at(workspace: string, key: string, hub?: string) {
    if (!isAbsolute(workspace) || (await realpath(workspace)) !== workspace)
      throw new JournalError('项目管理工作空间路径包含符号链接，未读取或写入日常文档')
    const documents = new JournalDocuments(workspace, key.slice(0, 16))
    if (hub && isAbsolute(hub)) {
      const within = relative(await realpath(hub).catch(() => hub), documents.root)
      if (within !== '..' && !within.startsWith('..' + sep) && !isAbsolute(within))
        throw new JournalError('汇总目录不能用于保存日常文档，请使用独立的项目管理工作空间')
    }
    return documents
  }

  private get root() {
    return join(this.workspace, journalFolder, this.source)
  }

  path(date: string) {
    const [year, month] = z.iso.date().parse(date).split('-')
    return join(this.root, year, month, date + '.md')
  }

  /** Verify every folder below the workspace. Returns false when one does not exist yet. */
  private async folder(path: string, create = false) {
    let current = this.workspace
    for (const part of relative(this.workspace, path).split(sep)) {
      current = join(current, part)
      if (create)
        await mkdir(current, { mode: 0o700 }).catch((err) => {
          if (err.code !== 'EEXIST') throw err
        })
      const info = await lstat(current).catch(missing)
      if (!info) return false
      if (!info.isDirectory() || (await realpath(current)) !== current)
        throw new JournalError('日常文档路径包含符号链接或不是普通目录，请先检查')
      if (await lstat(join(current, '.git')).catch(missing))
        throw new JournalError('日常文档目录属于其他仓库，未写入')
    }
    return true
  }

  async dates() {
    const dates: string[] = []
    if (!(await this.folder(this.root))) return dates
    for (const year of (await readdir(this.root)).filter((n) => /^\d{4}$/.test(n))) {
      await this.folder(join(this.root, year))
      for (const month of await readdir(join(this.root, year))) {
        if (!/^\d{2}$/.test(month)) continue
        const path = join(this.root, year, month)
        await this.folder(path)
        for (const name of await readdir(path)) {
          const date = name.slice(0, -3)
          if (
            name.endsWith('.md') &&
            date.startsWith(year + '-' + month + '-') &&
            z.iso.date().safeParse(date).success
          )
            dates.push(date)
        }
      }
    }
    return dates.sort()
  }

  async read(date: string) {
    const path = this.path(date)
    if (!(await this.folder(dirname(path)))) return undefined
    // An empty document is a saved document; only a missing file is undefined.
    try {
      return await readRegular(path)
    } catch (err) {
      if (['ELOOP', 'EMLINK'].includes((err as NodeJS.ErrnoException).code ?? ''))
        throw new JournalError('日常文档是符号链接，未读取或覆盖')
      return missing(err)
    }
  }

  /** Never replaces a file, even when another process creates it at the same moment. */
  async create(date: string, text: string, check: () => void) {
    const path = this.path(date)
    check()
    await this.folder(dirname(path), true)
    await writeAtomic(
      path,
      text,
      async () => {
        await this.folder(dirname(path))
        check()
      },
      publishNewFile,
    )
  }

  /**
   * The saved text of one day, for use as another day's document. Months have their own folders, so
   * relative images and links must follow; within a month the text is identical.
   */
  async carry(from: string, to: string) {
    const text = await this.read(from)
    const base = relative(dirname(this.path(to)), dirname(this.path(from)))
      .split(sep)
      .join('/')
    if (!text || !base) return text
    return rewriteMarkdownDestinations(text, (destination) => {
      const { path, suffix } = splitMarkdownDestinationSuffix(destination)
      if (!path || path.startsWith('/') || isExternalMarkdownDestination(destination))
        return destination
      return posix.join(base, path) + suffix
    })
  }
}

// Bold, links and code stay Markdown. Stored text was never rendered as HTML, so tags stay text.
const inline = (text: string) =>
  text
    .split(/(`[^`\n]+`)/g)
    .map((part, i) =>
      i % 2 ? part : part.replace(/<(?=[a-z/!?])(?!https?:|mailto:|br\s*\/?>)/gi, '\\<'),
    )
    .join('')

const cell = (text: string) =>
  inline(text.trim())
    // A pipe already preceded by an odd number of backslashes is escaped.
    .replace(/(\\*)\|/g, (all, slashes: string) => (slashes.length % 2 ? all : slashes + '\\|'))
    .replace(/\r\n|\r|\n/g, '<br>')

const heading = (title: string) => inline(title.trim().replace(/\s+/g, ' '))

function paragraphs(text: string) {
  if (/^\s*(```|~~~)/m.test(text)) return text.trim()
  const block = /^\s*([-*+]\s|\d+[.)]\s|>|\|)/
  let previous = ''
  let result = ''
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (!raw.trim()) {
      previous = ''
      continue
    }
    // Lists, quotes and tables stay together. Other lines were shown as separate paragraphs.
    const joined = block.test(previous) && (block.test(raw) || /^\s/.test(raw))
    const line = inline(joined ? raw : raw.trimStart()).replace(/^(#{1,6}\s)/, '\\$1')
    result += (result ? (joined ? '\n' : '\n\n') : '') + line.trimEnd()
    // A continuation line keeps its list open.
    previous = joined && !block.test(raw) ? previous : raw
  }
  return result
}

const order = (a: JournalNode, b: JournalNode) =>
  Number(b.pinned) - Number(a.pinned) || a.rank - b.rank

const withStatus = (node: JournalNode) =>
  [node.status === '推进中' ? '' : '状态：' + node.status, node.progress]
    .filter((text) => text.trim())
    .join('\n')

/** The one-time conversion of a structured record into the document the user edits from then on. */
export function renderJournalMarkdown(nodes: JournalNode[]) {
  const blocks = ['# ' + journalFolder]
  for (const section of nodes.filter((n) => !n.parent).sort(order)) {
    blocks.push('## ' + heading(section.title))
    const judgement = paragraphs(withStatus(section))
    if (judgement) blocks.push(judgement)
    const rows = nodes.filter((n) => n.parent === section.id).sort(order)
    blocks.push(
      [
        '| 事项 | 进展记录 | 计划 |',
        '| --- | --- | --- |',
        ...rows.map((n) => `| ${[n.title, withStatus(n), n.plan].map(cell).join(' | ')} |`),
      ].join('\n'),
    )
  }
  return blocks.join('\n\n') + '\n'
}
