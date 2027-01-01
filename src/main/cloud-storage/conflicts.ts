import { basename, extname } from 'node:path'
import { driveFolder, type CloudFile } from '../../shared/cloud-storage'
import { siblings } from './directories'
import { DriveError } from './errors'
import type { CloudStorageProvider } from './provider'

export function uploadName(path: string, copy: boolean) {
  const name = basename(path)
  if (!copy) return name
  const ext = extname(name)
  return basename(name, ext) + '-' + new Date().toISOString().replace(/[:.]/g, '-') + ext
}
export async function exportsFolder(
  p: CloudStorageProvider,
  id: string,
  create = false,
): Promise<string | undefined> {
  const matches = await siblings(p, id, 'exports')
  if (!matches.length && create) {
    const made = await p.createFolder(id, 'exports')
    const actual = await exportsFolder(p, id)
    if (actual !== made.id) throw new DriveError('conflict')
    return made.id
  }
  if (matches.length > 1 || (matches.length && matches[0].mimeType !== driveFolder))
    throw new DriveError('conflict', matches.slice(0, 100))
  return matches[0]?.id as string | undefined
}
export async function match(
  p: CloudStorageProvider,
  parent: string,
  name: string,
  policy: 'skip' | 'update' | 'copy',
  directory = false,
) {
  const files = await siblings(p, parent, name)
  if (!files.length) return
  if (policy === 'skip') return { skip: true as const }
  const f = files[0]
  if (
    files.length !== 1 ||
    policy === 'copy' ||
    (directory
      ? f.mimeType !== driveFolder
      : !f.version ||
        f.mimeType.startsWith('application/vnd.google-apps.') ||
        !f.capabilities?.canEdit) ||
    !f.parents?.includes(parent)
  )
    throw new DriveError('conflict', files.slice(0, 100))
  return { file: f }
}
export function sameContent(
  f: CloudFile,
  j: {
    fileId?: string
    folderId: string
    name: string
    size: number
    md5?: string
    previous?: string
  },
) {
  return (
    !!f.version &&
    f.version !== j.previous &&
    f.id === j.fileId &&
    f.name === j.name &&
    f.parents?.includes(j.folderId) &&
    !f.trashed &&
    f.size === String(j.size) &&
    !!j.md5 &&
    f.md5Checksum?.toLowerCase() === j.md5
  )
}
