import { lstat, realpath, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileService } from '../fs/file-service'
import { digest, maxData, missing, ProjectProblem, safeRead } from './personal-project'

export type SpaceFolders = { directory: string; planDirectory: string; timezone: string }
const records = new Set(['财务.md', '健康.md', '心理.md', '饮食.md', '食物采购.md'])
function deny(): never {
  throw new ProjectProblem('仅允许访问已授权的空间资料')
}
function validateParts(path: string) {
  if (
    path.length > 1024 ||
    path.split('/').some((p) => !p || p.startsWith('.') || /[\\:\x00-\x1f]/.test(p))
  )
    deny()
}
export function validateFolders(cfg: SpaceFolders) {
  for (const folder of [cfg.directory, cfg.planDirectory]) {
    validateParts(folder)
    if (/^(应用|应用数据|定时任务|科技日报)(\/|$)/i.test(folder)) deny()
  }
  return cfg
}
export function allowedDocument(path: string, cfg: SpaceFolders, dir = false) {
  if (path === '' && dir) return true
  validateParts(path)
  if (!dir && /\.(work|longterm)\.md$/i.test(path)) return false
  if (!dir && records.has(path)) return true
  if (!dir && /^科技日报\/\d{4}\/\d{2}\/\d{4}\.md$/.test(path)) return true
  if (dir && (path === cfg.directory || path === cfg.planDirectory)) return true
  if (path.startsWith(cfg.directory + '/')) {
    const rest = path.slice(cfg.directory.length + 1)
    if (
      dir
        ? /^\d{4}(?:\/\d{2}(?:-\d{2})?)?$/.test(rest)
        : /^\d{4}\/\d{2}(?:-\d{2})?\/\d{4}[_-][^/]+\.md$/i.test(rest)
    )
      return true
  }
  if (path.startsWith(cfg.planDirectory + '/')) {
    const rest = path.slice(cfg.planDirectory.length + 1)
    return dir
      ? /^(?:长期|年|[周月](?:\/\d{4})?)$/.test(rest)
      : /^(?:长期|年|[周月]\/\d{4})\/[^/]+\.md$/i.test(rest)
  }
  return false
}

// Virtual names, never arbitrary desktop paths. FileService remains the only writer.
export class SpaceDocuments {
  constructor(
    private root: string,
    private cfg: SpaceFolders,
    private files: FileService,
    private active: () => boolean,
  ) {
    validateFolders(cfg)
  }
  async target(relative: string, dir = false) {
    if (!allowedDocument(relative, this.cfg, dir)) deny()
    let current = this.root
    for (const part of relative ? relative.split('/') : []) {
      current = join(current, part)
      try {
        const st = await lstat(current)
        if (
          (!dir && current === join(this.root, relative) && !st.isFile()) ||
          st.isSymbolicLink() ||
          (!st.isDirectory() && (!st.isFile() || st.nlink !== 1)) ||
          (await realpath(current)) !== current
        )
          deny()
      } catch (err) {
        if (!missing(err)) throw err
      }
    }
    if (!this.active() || (await realpath(this.root)) !== this.root) deny()
    return current
  }
  async list(path: string) {
    const folder = await this.target(path, true)
    const entries = await readdir(folder, { withFileTypes: true }).catch((err) => {
      if (missing(err)) return []
      throw err
    })
    return entries
      .flatMap((item) => {
        const name = item.name
        const relative = path ? path + '/' + name : name
        if (
          (!item.isFile() && !item.isDirectory()) ||
          name.startsWith('.') ||
          (!path && !records.has(name))
        )
          return []
        try {
          if (!allowedDocument(relative, this.cfg, item.isDirectory())) return []
        } catch {
          return []
        }
        return [
          { name, type: item.isDirectory() ? 'directory' : 'file', path: '/space/' + relative },
        ]
      })
      .slice(0, 5001)
  }
  async read(path: string) {
    const text = await safeRead(await this.target(path), maxData)
    if (text === null) throw new ProjectProblem('ENOENT · 文件不存在')
    return { content: text, encoding: 'utf-8', hash: digest(text) }
  }
  async save(path: string, content: string, expectedHash: string | null) {
    if (Buffer.byteLength(content) > maxData) throw new ProjectProblem('单份资料不能超过 1 MB')
    const filePath = await this.target(path)
    const current = await safeRead(filePath, maxData)
    if (!this.active() || (current === null ? null : digest(current)) !== expectedHash)
      throw new ProjectProblem('文件已变化，请重新读取后再保存')
    const result = await this.files.saveTextDocument({ filePath, content, expectedHash })
    if (result.status !== 'saved') throw new ProjectProblem('保存冲突，请重新读取')
    return {
      status: 'saved',
      snapshot: { content: result.snapshot.content, hash: result.snapshot.hash },
    }
  }
}
