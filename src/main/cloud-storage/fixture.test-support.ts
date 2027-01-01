import { FileService } from '../fs/file-service'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { realpathSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { vi, expect } from 'vitest'
import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { StorageStore } from './store'
import { CloudStorageService } from './service'
import { driveScope } from './google/http'
import { driveFolder } from '../../shared/cloud-storage'
export const client = { clientId: 'test-client-id', clientSecret: 'test-client-secret' }
export const fields = { ...client, refreshToken: 'sentinel-refresh' }
export const credentialId = 'extension:google-drive:default'
export const tokens = {
  access_token: 'sentinel-access',
  expires_in: 3600,
  scope: driveScope,
  refresh_token: fields.refreshToken,
}
export const about = {
  user: { permissionId: 'me', emailAddress: 'me@example.test' },
  storageQuota: { usage: '7', limit: '20000000000000' },
}
export const folder = (id: string, parent?: string) => ({
  id,
  name: id,
  mimeType: driveFolder,
  parents: parent ? [parent] : [],
})
export function fakeDrive() {
  const original = globalThis.fetch
  const fetch = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.startsWith('http://127.0.0.1:')) return original(url, init)
    if (url === 'https://oauth2.googleapis.com/token') return Response.json(tokens)
    const u = new URL(url)
    if (u.pathname.endsWith('/about')) return Response.json(about)
    const tree = [
      folder('clip', 'disk'),
      { ...folder('studio', 'disk'), name: 'CCLink Studio' },
      folder('work', 'studio'),
      folder('external', 'clip'),
      { ...folder('video', 'work'), name: 'video.mp4', mimeType: 'video/mp4' },
    ]
    if (u.pathname.endsWith('/files')) {
      const q = u.searchParams.get('q') ?? ''
      return Response.json({
        files: tree.filter(
          (f) =>
            q.includes("'" + f.parents[0] + "' in parents") &&
            (!q.includes(' and name = ') || q.endsWith("'" + f.name + "'")),
        ),
      })
    }
    const item = tree.find((f) => u.pathname.endsWith('/' + f.id))
    if (item) return Response.json(item)
    if (u.pathname.endsWith('/root')) return Response.json(folder('disk'))
    return Response.json({}, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
export async function fixture(connected = true) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-drive-')))
  const file = join(root, 'credentials', 'credentials.json')
  const credentials = new CredentialService(new PlaintextCredentialStore(file), {
    userDataPath: root,
  })
  const directory = join(root, 'cloud-storage')
  await credentials.load()
  if (connected) {
    await credentials.setCredential({ id: credentialId, kind: 'generic', fields })
    const db = new StorageStore(directory)
    db.save({ ...db.profile(), accountKey: 'me' })
    db.bind(
      root,
      workspaceDirectoryIdentity(root)!,
      'me',
      'work',
      'studio',
      crypto.randomUUID(),
      'seed',
    )
    db.close()
  }
  const files = new FileService({
    getActiveWorkspace: () => root,
    machineBrowse: { protectedRoots: [directory, join(root, 'credentials')] },
  })
  const saved = vi.fn(async (_path: string) => true)
  const service = new CloudStorageService(directory, credentials, vi.fn(), files, saved)
  return {
    root,
    file,
    directory,
    service,
    files,
    saved,
    credentials,
    target: () => ({ connectionId: 'default' as const, revision: service.revision }),
    async close() {
      await service.stop()
      rmSync(root, { recursive: true, force: true })
      expect(existsSync(root)).toBe(false)
    },
  }
}
