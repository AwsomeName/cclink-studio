import { projectResourcePath } from '../../../shared/project-resource-path'
import { projectView } from '../../../shared/project-view'
import { check, checkRelative } from '../../../shared/project-remote-read'
import type { DesignListing } from '../../../shared/cad/speaker-fit'
import { designData } from '../../../shared/cad/product-design/design-data'
import {
  type GroupFile,
  type ProjectEntry,
  type ProjectFileSource,
  fileHash,
} from '../../fs/project-file-source'

export const manifestLimit = 2 * 1024 * 1024
export function parseDesign(bytes: Buffer) {
  const data = designData.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  return { hash: fileHash(bytes), data }
}
export function designRelative(source: ProjectFileSource, path: string) {
  const root = source.project.ref.path.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
  if (!path.startsWith(root)) throw Error('请选择当前项目内的文件')
  const relative = path.slice(root.length)
  checkRelative(relative)
  if (projectResourcePath.parse(relative) !== relative) throw Error('项目文件路径无效')
  return relative
}
export function designGuard(source: ProjectFileSource, signal: AbortSignal) {
  check(signal)
  source.project.assertCurrent()
}
export async function designAccess(source: ProjectFileSource, signal: AbortSignal) {
  const access = await source.access(signal)
  designGuard(source, signal)
  const { reason } = projectView(source.project.ref, 'product-design', access)
  if (reason) throw Error(reason)
  return access
}

// Only the catalog reads manifests. The lazy picker lists one directory at a time.
export async function listDesigns(
  source: ProjectFileSource,
  signal: AbortSignal,
  folder?: string,
): Promise<DesignListing> {
  const { canReadBinary } = await designAccess(source, signal)
  const guard = () => designGuard(source, signal)
  guard()
  const files: DesignListing['files'] = []
  function collect(parent: string, entries: ProjectEntry[], browse: boolean) {
    for (const entry of entries) {
      if (entry.linked || entry.name.startsWith('.')) continue
      const path = parent ? parent + '/' + entry.name : entry.name
      if (entry.type === 'directory') {
        if (browse) files.push({ type: 'directory', path })
      } else if (/\.ste?p$/i.test(path)) {
        if (browse || parent === '产品设计') files.push({ type: 'step', path })
      } else if (/\.(md|txt|csv|json|ya?ml)$/i.test(path)) files.push({ type: 'text', path })
    }
  }
  if (folder !== undefined) {
    const entries = await source.list(folder, signal)
    guard()
    collect(folder, entries, true)
    return { kind: 'listDesigns', canReadBinary, items: [], files }
  }
  const discover = async (batch: AbortSignal) => {
    files.length = 0
    const plans: GroupFile[] = []
    const roots = await source.list('', batch)
    designGuard(source, batch)
    const base = roots.find((e) => e.name === '产品设计')
    if (!base) return { files: plans }
    if (base.linked || base.type !== 'directory') throw Error('产品设计必须是项目内普通目录')
    const entries = await source.list('产品设计', batch)
    designGuard(source, batch)
    collect('产品设计', entries, false)
    const dirs = entries.filter(
      (e) => e.type === 'directory' && !e.linked && !e.name.startsWith('.'),
    )
    for (let i = 0; i < dirs.length; i += 4) {
      await Promise.all(
        dirs.slice(i, i + 4).map(async (entry) => {
          const dir = '产品设计/' + entry.name
          const children = await source.list(dir, batch)
          designGuard(source, batch)
          const manifest = children.find((e) => e.name === 'design.json')
          if (manifest) {
            if (manifest.type !== 'file' || manifest.linked)
              throw Error(dir + ' 的 design.json 不是普通文件')
            plans.push({ path: dir + '/design.json', maxBytes: manifestLimit, size: manifest.size })
          }
          collect(dir, children, false)
          if (files.length > 4096) throw Error('设计资料过多，请分目录查看')
        }),
      )
      designGuard(source, batch)
    }
    plans.sort((a, b) => a.path.localeCompare(b.path))
    files.sort((a, b) => a.path.localeCompare(b.path))
    return { files: plans, revision: JSON.stringify(files) }
  }
  const manifests = await source.readGroup(discover, 16 * 1024 * 1024, signal)
  guard()
  const items = [...manifests]
    .map(([path, bytes]) => {
      const dir = path.slice(0, -'/design.json'.length)
      try {
        return { path: dir, title: parseDesign(bytes).data.title }
      } catch {
        return { path: dir, title: dir.split('/').pop()! + ' · 清单格式错误' }
      }
    })
    .sort((a, b) => a.path.localeCompare(b.path))
  return { kind: 'listDesigns', canReadBinary, items, files }
}
