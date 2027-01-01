import { projectView } from '../../shared/project-view'
import { relative, sep } from 'node:path'
import { productDocumentFolders } from '../../shared/app-development'
import { ProjectFileError } from '../../shared/project-file-error'
import { check } from '../../shared/project-remote-read'
import type {
  GroupFile,
  ProjectEntry,
  ProjectFileAccess,
  ProjectFileSource,
} from './project-file-source'
import { MAX_DEPTH, RESERVED } from './product-deliverables'
import type { ProductRuns } from './product-runs'
import {
  scanProduct,
  screenMockupName,
  MAX_YAML_BYTES,
  MAX_AUX_FILE_BYTES as auxLimit,
  MAX_AUX_TOTAL_BYTES,
  MAX_TOTAL_BYTES,
  MAX_ENTRIES,
  MAX_YAML_FILES,
  type ProductDetails,
} from './product-scan'

// Walk only the product manifests and workflow evidence. Shared assets, case
// materials, screenshots and build output never enter the navigation snapshot.
function includeFile(folder: string, name: string) {
  if (name.startsWith('.')) return false
  const path = folder + '/' + name
  return (
    (folder.startsWith('runs/') && !!productDocumentFolders.get(folder)?.test(name)) ||
    path === '_shared/index.md' ||
    /^(screens|scenes|rounds)\/[^/]+\.yaml$/.test(path) ||
    /^cases\/(index\.yaml|[^/]+\/(case\.yaml|sign\.json|results\/[^/]+\/result\.json))$/.test(
      path,
    ) ||
    /^(cases\/[^/]+|runs\/4-iterate)\/issues\/ISSUE-\d{4,}\.md$/.test(path) ||
    /^runs\/4-iterate\/signoffs\/[^/]+\.json$/.test(path)
  )
}

function includeFolder(folder: string, name: string) {
  if (name.startsWith('.')) return false
  if (folder === 'runs') return productDocumentFolders.has('runs/' + name)
  if (folder === 'runs/4-iterate') return name === 'issues' || name === 'signoffs'
  if (folder === 'cases') return name !== 'materials'
  if (/^cases\/[^/]+$/.test(folder)) return name === 'results' || name === 'issues'
  if (folder === 'mockups') return name === 'b'
  return false
}

export async function readProductProject(
  source: ProjectFileSource,
  signal: AbortSignal,
  runs?: ProductRuns,
  onAccess?: (access: ProjectFileAccess | null) => void,
) {
  const guard = () => {
    check(signal)
    source.project.assertCurrent()
  }
  const access = await source.access(signal).catch((error) => {
    guard()
    if (error instanceof ProjectFileError && error.code === 'denied') onAccess?.(null)
    throw error
  })
  guard()
  onAccess?.(access)
  const { reason } = projectView(source.project.ref, 'app-development', access)
  if (reason) throw new ProjectFileError('unavailable', reason)
  const entries = new Map<string, ProjectEntry[]>()
  const documents = new Map<string, string[]>()
  const discover = async (batch: AbortSignal) => {
    entries.clear()
    documents.clear()
    const files: GroupFile[] = []
    let count = 0
    let yaml = 0
    const list = async (path: string) => {
      const result = await source.list(path, batch)
      guard()
      check(batch)
      const items = path ? result : result.filter((e) => e.name === 'product')
      count += items.length
      if (count > MAX_ENTRIES) throw new ProjectFileError('too-large', '产品目录条目超过扫描上限')
      entries.set(path, items)
      return items
    }
    const queue = [{ path: 'product', folder: '', depth: 0 }]
    const product = (await list(''))[0]
    guard()
    if (!product) queue.length = 0
    else if (product.linked || product.type !== 'directory')
      throw new ProjectFileError('denied', 'product 必须为项目内的普通目录')
    const visit = async ({ path, folder, depth }: (typeof queue)[number]) => {
      if (depth > MAX_DEPTH) throw new ProjectFileError('too-large', '产品目录超过层数上限')
      const items = await list(path)
      guard()
      if (/^cases\/[^/]+\/results$/.test(folder)) {
        // Same precedence as readLatestCaseResult. Stop at the first actual record.
        const history = items
          .filter((e) => !e.name.startsWith('.') && e.name !== 'latest' && e.type === 'directory')
          .map((e) => e.name)
          .sort()
          .reverse()
        if (items.some((e) => e.name === 'latest')) history.unshift('latest')
        for (const id of history) {
          const dir = path + '/' + id
          const record = (await list(dir)).find((e) => e.name === 'result.json')
          guard()
          if (!record) continue
          if (record.linked || record.type !== 'file') throw new ProjectFileError('denied')
          files.push({ path: dir + '/result.json', maxBytes: auxLimit, size: record.size })
          break
        }
        return
      }
      for (const item of items) {
        const { name, type, linked, size } = item
        if (name.startsWith('.')) continue
        const child = path + '/' + name
        const manifest = !folder && name === (depth ? 'node.yaml' : 'product.yaml')
        const wanted = manifest || includeFile(folder, name)
        const descend = folder
          ? includeFolder(folder, name)
          : RESERVED.has(name) || (depth === 0 && name === '_shared')
        if (descend && type !== 'directory' && !(folder === 'cases' && !linked))
          throw new ProjectFileError('invalid', child + ' 不是普通目录或为链接')
        if (linked && (wanted || descend || (folder === 'mockups' && name.endsWith('.html'))))
          throw new ProjectFileError('denied', child + ' 为链接，已拒绝读取')
        if (wanted) {
          if (type !== 'file') throw new ProjectFileError('invalid', child + ' 不是普通文件')
          const spec = manifest || ['screens', 'scenes', 'rounds'].includes(folder)
          if (spec && ++yaml > MAX_YAML_FILES)
            throw new ProjectFileError('too-large', '产品资料数量超过扫描上限')
          files.push({ path: child, maxBytes: spec ? MAX_YAML_BYTES : auxLimit, size })
        }
        if (
          type === 'file' &&
          !linked &&
          (manifest || productDocumentFolders.get(folder)?.test(name))
        ) {
          const owner = folder ? path.slice(0, -folder.length - 1) : path
          const docs = documents.get(owner) ?? []
          docs.push(child)
          documents.set(owner, docs)
        }
        if (linked || type !== 'directory') continue
        if (descend) queue.push({ path: child, folder: folder ? folder + '/' + name : name, depth })
        else if (!folder) queue.push({ path: child, folder: '', depth: depth + 1 })
      }
    }
    while (queue.length) {
      await Promise.all(queue.splice(0, 4).map(visit))
      guard()
    }
    files.sort((a, b) => (a.path < b.path ? -1 : 1))
    const revision = JSON.stringify(
      [...entries.keys()]
        .sort()
        .map((path) => [
          path,
          entries
            .get(path)!
            .map((e) => [
              e.name,
              e.type,
              e.linked,
              e.size,
              e.lastModified,
              path && e.directoryVersion,
            ]),
        ]),
    )
    return { files, revision }
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  function text(data: Buffer) {
    const value = decoder.decode(data)
    if (value.includes('\0')) throw new ProjectFileError('invalid', '产品资料不是文本')
    return value
  }
  const mockups = (manifests: ReadonlyMap<string, Buffer>) => {
    const selected = new Map<string, GroupFile>()
    for (const [path, data] of manifests) {
      const match = /^(.+)\/screens\/([^/]+)\.yaml$/.exec(path)
      if (!match || path.endsWith('.b.yaml')) continue
      const dir = match[1] + '/mockups'
      if (!entries.has(dir)) continue
      const name = screenMockupName(text(data), match[2])
      if (!name) continue
      for (const folder of [dir, dir + '/b']) {
        const item = entries.get(folder)?.find((e) => e.name === name)
        if (!item) continue
        if (item.type !== 'file' || item.linked)
          throw new ProjectFileError('denied', '原型必须为普通文件')
        const file = folder + '/' + item.name
        selected.set(file, { path: file, maxBytes: auxLimit, size: item.size })
      }
    }
    return [...selected.values()]
  }
  const bytes = await source.readGroup(
    discover,
    MAX_TOTAL_BYTES + MAX_AUX_TOTAL_BYTES,
    signal,
    mockups,
  )
  guard()
  const details: ProductDetails = new Map()
  // Normalize only the virtual projection root. Local book ids retain the original basename.
  const { ref } = source.project
  const root = ref.kind === 'remote' ? ref.path.replaceAll('\\', '/') : ref.path
  const key = (path: string) => relative(root, path).split(sep).join('/')
  const snapshot = await scanProduct(
    {
      readDir: async (path) =>
        (entries.get(key(path)) ?? []).map((e) => ({
          name: e.name,
          type: e.type,
          path: path + '/' + e.name,
          ...(e.linked ? { symbolicLink: {} } : {}),
        })),
      stat: async (path) => {
        const file = key(path)
        const data = bytes.get(file)
        if (!data) {
          const slash = file.lastIndexOf('/')
          if (entries.get(file.slice(0, slash))?.some((e) => e.name === file.slice(slash + 1)))
            throw new ProjectFileError('conflict', file + ' 未完整读取')
          throw Object.assign(Error('文件不存在'), { code: 'ENOENT' })
        }
        return { type: 'file', size: data.length }
      },
      readFile: async (path) => ({ content: text(bytes.get(key(path))!), encoding: 'utf-8' }),
    },
    root,
    signal,
    source.project.ref.kind === 'local' ? runs : undefined,
    details,
    ref.kind === 'remote',
  )
  guard()
  if (source.project.ref.kind === 'remote' && !snapshot.complete) {
    const reason =
      snapshot.issues[0] ?? snapshot.nodes.find((node) => node.issues.length)?.issues[0]
    throw new ProjectFileError('invalid', reason || '产品资料扫描不完整')
  }
  const html = new Map([...bytes].filter(([path]) => path.endsWith('.html')))
  return {
    snapshot,
    details,
    html,
    documents: Object.fromEntries([...documents].map(([dir, paths]) => [dir, paths.sort()])),
    canReadBinary: access.canReadBinary,
  }
}
