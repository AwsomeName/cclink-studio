import { createHash } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writingFiles } from '../../shared/promotion-writing'
import { assetKind } from '../../shared/promotion-assets'
import {
  isManuscript,
  type Manuscript,
  type ManuscriptPlatform,
  type SubmissionRef,
} from '../../shared/article-publishing/submission'
import { resolveSafeSubdir } from '../fs/product-fs-guard'

function segments(root: string, target: string) {
  const rel = relative(root, target)
  if (
    !rel ||
    isAbsolute(rel) ||
    rel.split(sep).includes('..') ||
    target.split(/[\\/]/u).includes('..')
  )
    throw Error('请选择当前项目内的稿件文件夹或 Markdown')
  return rel.split(sep)
}

/** Reject links even when their targets are inside the workspace. */
export async function checkedManuscriptFile(root: string, target: string) {
  const parts = segments(root, target)
  const name = parts.pop()!
  const dir = await resolveSafeSubdir(root, parts, false)
  if (!dir) throw Error('稿件目录不存在')
  const path = join(dir, name)
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || !stat.isFile()) throw Error('稿件不允许符号链接或特殊文件')
  const canonical = await realpath(path)
  segments(root, canonical)
  return { path: canonical, size: stat.size }
}

export async function inspectManuscript(
  workspacePath: string,
  workspaceId: string,
  path: string,
  platform: ManuscriptPlatform,
): Promise<Manuscript> {
  const root = await realpath(workspacePath)
  const parts = segments(workspacePath, path)
  const parent = await resolveSafeSubdir(root, parts.slice(0, -1), false)
  if (!parent) throw Error('稿件目录不存在')
  const target = join(parent, parts.at(-1)!)
  const info = await lstat(target)
  if (info.isSymbolicLink()) throw Error('请选择实际稿件，不能使用符号链接')
  const files: Manuscript['files'] = []
  let scanned = 0
  async function scan(folder: string, depth: number) {
    if (depth > 8) throw Error('稿件目录超过 8 层，请选择具体的稿件文件夹')
    for await (const entry of await opendir(folder)) {
      if (++scanned > 500) throw Error('目录过大，请选择包含不超过 500 项的稿件文件夹')
      if (entry.isSymbolicLink()) throw Error('稿件内不能包含符号链接：' + entry.name)
      if (entry.name.startsWith('.')) continue
      const child = join(folder, entry.name)
      if (entry.isDirectory()) {
        const safe = await resolveSafeSubdir(root, segments(root, child), false)
        if (!safe) throw Error('稿件目录已变化，请重新选择')
        await scan(safe, depth + 1)
      } else {
        const file = await checkedManuscriptFile(root, child)
        const kind =
          depth === 0 && entry.name !== writingFiles.outline && isManuscript(entry.name)
            ? 'markdown'
            : (assetKind(entry.name) ?? 'file')
        files.push({ ...file, name: relative(canonical, file.path), kind })
      }
    }
  }
  const canonical = await realpath(target)
  segments(root, canonical)
  if (info.isDirectory()) {
    await scan(canonical, 0)
    files.sort(
      (a, b) =>
        Number(b.kind === 'markdown') - Number(a.kind === 'markdown') ||
        a.name.localeCompare(b.name),
    )
  } else if (isManuscript(target)) {
    files.push({
      ...(await checkedManuscriptFile(root, target)),
      name: basename(target),
      kind: 'markdown',
    })
  }
  const bodies = files.filter((f) => f.kind === 'markdown')
  if (bodies.length !== 1)
    throw Error(
      bodies.length
        ? '稿件文件夹有多篇正文，请直接选择一篇 Markdown'
        : '请选择包含 Markdown 正文的稿件文件夹或独立 Markdown',
    )
  const markdownPath = bodies[0].path
  const key =
    'submission-' +
    createHash('sha256')
      .update(JSON.stringify([workspaceId, platform, relative(root, canonical)]))
      .digest('hex')
  return { ref: { platform, markdownPath, path: canonical, key }, files }
}

export async function verifyManuscript(
  workspacePath: string,
  workspaceId: string,
  submission: SubmissionRef,
  markdownPath: string,
) {
  const root = await realpath(workspacePath)
  segments(root, markdownPath)
  const current = await inspectManuscript(root, workspaceId, submission.path, submission.platform)
  if (
    current.ref.key !== submission.key ||
    current.ref.markdownPath !== submission.markdownPath ||
    current.ref.markdownPath !== resolve(markdownPath)
  )
    throw Error('稿件或项目已变化，请重新选择')
  return current
}
