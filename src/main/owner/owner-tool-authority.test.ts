import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AFFAIR_FOLDER } from '../../shared/owner/affair'
import { canonicalDeskFiles } from './owner-desk-files'
import { ownerToolAuthority } from './owner-tool-authority'

it.runIf(process.platform === 'darwin')(
  'rechecks actual desk access before continuing a Mac command',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-desk-access-')))
    try {
      const project = join(root, 'project')
      const personal = join(root, 'personal')
      const data = join(root, 'data')
      const ownerId = '11111111-1111-4111-8111-111111111111'
      const own = join(project, AFFAIR_FOLDER, 'mine')
      const peer = join(project, AFFAIR_FOLDER, 'peer')
      for (const path of [own, peer, personal, data]) await mkdir(path, { recursive: true })
      const desk = await canonicalDeskFiles(project, personal, data, {
        readRoots: [own],
        deniedRoots: [],
      })
      const check = (deniedRoots: string[], readRoots = [own]) =>
        ownerToolAuthority(
          {
            conversationId: 'owner-desk-' + ownerId,
            ownerSession: { ownerId, affairId: null },
            ownerDeskFiles: desk,
            permissionMode: 'full',
            trustedWorkspace: { kind: 'local', rootPath: project, workspaceKey: project },
            runOwnerCommand: async () => undefined,
          },
          {
            get: async () => ({ status: 'active', level: 'full' }),
            deskPath: async () => project,
          } as never,
          {
            affairFolders: async () => deniedRoots,
            deskFolders: async () => ({ readRoots, deniedRoots }),
          } as never,
          async () => personal,
          data,
        )
      await expect(check([peer])).resolves.toMatchObject({ ownerId, cwd: project })
      for (const denied of [own, join(own, 'private'), join(project, 'new-private')])
        await expect(check([denied])).rejects.toThrow('交办目录已变化')
      await expect(check([peer], [])).rejects.toThrow('交办目录已变化')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
