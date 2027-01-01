import { initiate, send, transferHttp } from './transfer-http'
import { z } from 'zod'
import { driveFolder, driveId, cloudFile, bytes } from '../../../shared/cloud-storage'
import type { CloudStorageProvider } from '../provider'
import { DriveError } from '../errors'
import { metadata } from './http'
const fields =
  'id,name,mimeType,parents,size,version,modifiedTime,sha256Checksum,md5Checksum,trashed,capabilities(canDownload,canEdit,canTrash)'
const about = z.object({
  user: z.object({ permissionId: driveId, emailAddress: z.string().min(1).max(320) }),
  storageQuota: z.object({ limit: bytes.optional(), usage: bytes.optional() }).optional(),
})
const page = z.object({
  nextPageToken: z.string().max(8192).optional(),
  incompleteSearch: z.boolean().optional(),
  files: z.array(cloudFile).max(100),
})
function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value)
  if (!result.success) throw new DriveError('invalid_response')
  return result.data
}
const quote = (name: string) => "'" + name.replace(/['\\]/g, '\\$&') + "'"
export class DriveProvider implements CloudStorageProvider {
  readonly kind = 'google-drive'
  readonly capabilities = new Set([
    'identity',
    'quota',
    'list',
    'search',
    'stat',
    'createFolder',
    'upload',
    'download',
    'trash',
  ])
  constructor(
    private access: string,
    private signal: AbortSignal,
  ) {}
  media(id: string, offset: number) {
    return transferHttp(
      'https://www.googleapis.com/drive/v3/files/' + driveId.parse(id) + '?alt=media',
      this.access,
      this.signal,
      { headers: { Range: 'bytes=' + offset + '-', 'Accept-Encoding': 'identity' } },
    )
  }
  async allocate() {
    const result = parse(
      z.object({ ids: z.array(driveId).length(1) }),
      await metadata(this.access, this.signal, 'files/generateIds', { count: '1', space: 'drive' }),
    )
    return result.ids[0]
  }
  initiate(...args: Parameters<CloudStorageProvider['initiate']>) {
    return initiate(this.access, this.signal, ...args)
  }
  send(...args: Parameters<CloudStorageProvider['send']>) {
    return send(this.access, this.signal, ...args)
  }
  async identity() {
    const data = parse(
      about,
      await metadata(this.access, this.signal, 'about', {
        fields: 'user(permissionId,emailAddress,displayName),storageQuota(usage,limit)',
      }),
    )
    return {
      accountKey: data.user.permissionId,
      email: data.user.emailAddress,
      ...data.storageQuota,
    }
  }
  async list(parent: string, token?: string, exactName?: string) {
    const q =
      quote(driveId.parse(parent)) +
      ' in parents and trashed = false' +
      (exactName !== undefined ? ' and name = ' + quote(exactName) : '')
    const result = parse(
      page,
      await metadata(this.access, this.signal, 'files', {
        q,
        spaces: 'drive',
        fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
        orderBy: 'folder,name_natural',
        pageSize: '100',
        ...(token ? { pageToken: token } : {}),
      }),
    )
    return {
      files: result.files.filter((f) => !f.trashed),
      next: result.nextPageToken,
      incomplete: !!result.incompleteSearch,
    }
  }
  async createFolder(parent: string, name: string) {
    const file = parse(
      cloudFile,
      await metadata(
        this.access,
        this.signal,
        'files',
        { fields },
        { name, mimeType: driveFolder, parents: [driveId.parse(parent)] },
      ),
    )
    if (file.name !== name || file.mimeType !== driveFolder || !file.parents?.includes(parent))
      throw new DriveError('invalid_response')
    return file
  }
  async trash(id: string) {
    await metadata(
      this.access,
      this.signal,
      'files/' + driveId.parse(id),
      { fields: 'id,trashed' },
      { trashed: true },
      'PATCH',
    )
  }
  async stat(id: string, includeTrashed = false) {
    const file = parse(
      cloudFile,
      await metadata(this.access, this.signal, 'files/' + driveId.parse(id), { fields }),
    )
    if ((!includeTrashed && file.trashed) || (id !== 'root' && file.id !== id))
      throw new DriveError('forbidden')
    return file
  }
}
