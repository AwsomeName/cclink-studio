import {
  driveFolder,
  type BindInput,
  type CloudFile,
  type DriveView,
  type QueryInput,
} from '../../shared/cloud-storage'
import type { CloudStorageProvider } from './provider'
import type { Profile } from './store'
import { DriveError } from './errors'

export async function siblings(provider: CloudStorageProvider, parent: string, name: string) {
  const files = new Map<string, CloudFile>()
  let token: string | undefined
  const seen = new Set<string>()
  for (;;) {
    if (token && seen.has(token)) throw new DriveError('unmapped')
    if (token) seen.add(token)
    const page = await provider.list(parent, token, name)
    if (page.incomplete) throw new DriveError('unmapped')
    for (const f of page.files) if (f.name === name) files.set(f.id, f)
    if (!page.next) return [...files.values()]
    token = page.next
  }
}
async function parents(provider: CloudStorageProvider, id: string, disk: CloudFile) {
  const trail: CloudFile[] = []
  const seen = new Set<string>()
  while (id !== disk.id && id !== 'root') {
    if (seen.has(id) || seen.size >= 64) throw new DriveError('unmapped')
    seen.add(id)
    const folder = await provider.stat(id)
    if (folder.mimeType !== driveFolder || folder.parents?.length !== 1)
      throw new DriveError('unmapped')
    trail.unshift(folder)
    id = folder.parents[0]
  }
  return [disk, ...trail]
}
export async function colabPath(provider: CloudStorageProvider, id: string) {
  const trail = await parents(provider, id, await provider.stat('root'))
  const path = ['/content/drive/MyDrive']
  for (const folder of trail.slice(1)) {
    const name = folder.name
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0'))
      throw new DriveError('unmapped')
    const matches = await siblings(provider, folder.parents![0], name)
    if (matches.length !== 1 || matches[0].id !== folder.id) throw new DriveError('unmapped')
    path.push(name)
  }
  return path.join('/')
}
async function rootFolder(
  provider: CloudStorageProvider,
  profile: Profile,
  disk: CloudFile,
  create?: () => void,
) {
  if (profile.rootId) {
    const trail = await parents(provider, profile.rootId, disk)
    return trail.at(-1)!
  }
  const roots = (await siblings(provider, disk.id, profile.rootName)).filter(
    (f) => f.mimeType === driveFolder,
  )
  if (roots.length > 1) throw new DriveError('ambiguous', roots.slice(0, 100))
  if (roots.length) return roots[0]
  if (!create) throw new DriveError('missing_root')
  create()
  const created = await provider.createFolder(disk.id, profile.rootName)
  const latest = (await siblings(provider, disk.id, profile.rootName)).filter(
    (f) => f.mimeType === driveFolder,
  )
  if (latest.length !== 1 || latest[0].id !== created.id)
    throw new DriveError('ambiguous', latest.slice(0, 100))
  return created
}

export async function resolveBinding(
  provider: CloudStorageProvider,
  profile: Profile,
  input: BindInput,
  check: () => void,
) {
  const disk = await provider.stat('root')
  const selected = { ...profile, rootId: input.rootId ?? profile.rootId }
  if (input.folderId) {
    const trail = await parents(provider, input.folderId, disk)
    if (input.rootId) await parents(provider, input.rootId, disk)
    if (!selected.rootId && trail[1]?.name === profile.rootName) selected.rootId = trail[1].id
    return { folder: trail.at(-1)!, rootId: selected.rootId }
  }
  if (!input.create) throw new DriveError('workspace')
  const root = await rootFolder(provider, selected, disk, check)
  const candidates = (await siblings(provider, root.id, input.create)).filter(
    (f) => f.mimeType === driveFolder,
  )
  if (candidates.length) throw new DriveError('ambiguous', candidates.slice(0, 100))
  check()
  const folder = await provider.createFolder(root.id, input.create)
  const latest = (await siblings(provider, root.id, input.create)).filter(
    (f) => f.mimeType === driveFolder,
  )
  if (latest.length !== 1 || latest[0].id !== folder.id)
    throw new DriveError('ambiguous', latest.slice(0, 100))
  return { rootId: root.id, folder }
}
export async function locate(
  provider: CloudStorageProvider,
  profile: Profile,
  binding: string | undefined,
  view: Partial<DriveView>,
) {
  if (view.scope === 'workspace' && !binding) throw new DriveError('unbound')
  const disk = await provider.stat('root')
  const anchor =
    view.scope === 'workspace'
      ? binding!
      : view.scope === 'studio'
        ? (await rootFolder(provider, profile, disk)).id
        : disk.id
  const trail = await parents(provider, view.folderId ?? anchor, disk)
  const index = trail.findIndex((f) => f.id === anchor)
  if (index < 0) throw new DriveError('forbidden')
  return trail.slice(index)
}
type BrowseInput = Extract<QueryInput, { action: 'list' | 'search' }>
const types = {
  folder: (f: CloudFile) => f.mimeType === driveFolder,
  video: (f: CloudFile) =>
    f.mimeType.startsWith('video/') || /\.(mp4|mkv|mov|webm|avi|m4v)$/i.test(f.name),
  weights: (f: CloudFile) => /\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|h5)$/i.test(f.name),
  dataset: (f: CloudFile) => /\.(csv|jsonl?|parquet|arrow|tfrecord|npz|npy)$/i.test(f.name),
  archive: (f: CloudFile) => /\.(zst|gz|tar|zip|7z|rar|tgz|xz)$/i.test(f.name),
  cad: (f: CloudFile) => /\.(step|stp|stl|iges|igs|dxf|dwg|fcstd|3mf)$/i.test(f.name),
}
export type Scan = {
  queue: { parent: string; token?: string; name?: string }[]
  seen: Set<string>
  tokens: Set<string>
  partial: boolean
}
export async function browse(
  provider: CloudStorageProvider,
  input: BrowseInput,
  parent: string,
  previous?: Scan,
) {
  const state: Scan = previous
    ? structuredClone(previous)
    : { queue: [{ parent }], seen: new Set([parent]), tokens: new Set(), partial: false }
  const files: CloudFile[] = []
  // A page is a bounded slice of the traversal, including empty Google pages with tokens.
  for (let budget = 0; budget < 8 && state.queue.length && files.length === 0; budget++) {
    const current = state.queue.shift()!
    const page = await provider.list(current.parent, current.token)
    state.partial ||= page.incomplete
    if (page.next) {
      const key = current.parent + ':' + page.next
      if (state.tokens.has(key)) state.partial = true
      else {
        state.tokens.add(key)
        state.queue.unshift({ ...current, token: page.next })
      }
    }
    for (const file of page.files) {
      if (state.seen.has(file.id)) continue
      state.seen.add(file.id)
      if (input.action === 'search') {
        const directory = file.mimeType === driveFolder
        if (directory) state.queue.push({ parent: file.id, name: file.name })
        const term = input.name?.toLowerCase()
        if (
          term &&
          !file.name.toLowerCase().includes(term) &&
          !current.name?.toLowerCase().includes(term)
        )
          continue
        if (input.type && ((directory && input.type !== 'folder') || !types[input.type](file)))
          continue
      }
      files.push(file)
    }
    if (state.seen.size >= 20000 || state.tokens.size >= 2000) {
      state.partial ||= !!state.queue.length
      state.queue = []
    }
  }
  return { files, incomplete: state.partial, next: state.queue.length ? state : undefined }
}
