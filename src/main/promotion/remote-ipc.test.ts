import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import {
  remoteWorkspaceRef,
  localWorkspaceRef,
  sameWorkspaceIdentity,
  type WorkspaceRef,
} from '../../shared/workspace-ref'
import { promotionTopicsIpc, type PromotionTopicsApi } from '../../shared/promotion-topics'
import type { RemoteProvider } from '../../shared/remote-protocol'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { registerRemotePromotion } from './remote-ipc'

const handlers = vi.hoisted(() => new Map())
vi.mock('../ipc/trusted-renderer-guard', () => ({
  captureForegroundWorkspace: (guard: { current: () => WorkspaceRef }) => (ref: WorkspaceRef) =>
    sameWorkspaceIdentity(guard.current(), ref),
  registerTrustedIpcContract: (
    contract: { channel: string; parseArgs: (input: unknown[]) => unknown[] },
    _: unknown,
    handler: (...args: unknown[]) => unknown,
  ) => {
    handlers.set(contract.channel, (...args: unknown[]) =>
      handler({ sender: { id: 1 } }, ...contract.parseArgs(args)),
    )
  },
}))

it('projects only the original project records and checks its remote source again in the local publishing workspace', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'promotion-ipc-')))
  try {
    const ref = remoteWorkspaceRef(
      { endpointId: 'A', workspaceId: 'same', path: '/project' },
      'codexhost',
    )
    const other = { ...ref, endpointId: 'B' }
    let active: WorkspaceRef = ref
    let content = '# 旧稿'
    const provider = {
      readFile: vi.fn(async ({ path }: { path: string }) => ({
        success: true,
        file: { path, complete: true, content },
      })),
    } as unknown as RemoteProvider
    const getProjectSnapshot = vi.fn((root: string) => ({
      success: true,
      data: {
        revision: 2,
        affairs: [
          {
            id: 'original',
            workspaceRef: localWorkspaceRef(root),
            submission: {},
            articlePublishing: {},
          },
          {
            id: 'wrong',
            workspaceRef: localWorkspaceRef('/other'),
            submission: {},
            articlePublishing: {},
          },
        ],
      },
    }))
    const owner = { currentOwnerKey: 'first' }
    const runtime = {
      trustedRendererGuard: { current: () => active },
      localIdentityService: owner,
      workspaceStateService: {
        getLocalProjectId: async (root: string) => root,
        getActivation: () => ({ ref: active }),
        assertActivation: (saved: { ref: WorkspaceRef }) => {
          if (saved.ref !== active) throw Error('切换')
        },
      },
      webAffairService: { getProjectSnapshot },
      fileService: { registerKnownWorkspaces: vi.fn() },
    } as unknown as CclinkStudioRuntimeState
    const check = registerRemotePromotion(runtime, home, () => provider)
    const snapshot: PromotionTopicsApi['snapshot'] = handlers.get(
      promotionTopicsIpc.snapshot.channel,
    )
    const history: PromotionTopicsApi['history'] = handlers.get(promotionTopicsIpc.history.channel)
    const result = await snapshot(ref, { platform: 'zhihu', path: '稿件.md' })
    expect((await history(ref)).snapshot.affairs.map((a) => a.id)).toEqual(['original'])
    await expect(history(other)).rejects.toThrow('切换')
    active = other
    expect((await history(other)).snapshot.affairs).toEqual([])
    expect(getProjectSnapshot).toHaveBeenCalledTimes(1)
    active = localWorkspaceRef(result.root)
    const recheck = () => check(result.root, result.source, result.version)
    await expect(recheck()).resolves.toBeUndefined()
    active = ref
    const folder = '/project/draft'
    const node = (name: string) => ({
      name,
      id: name,
      path: folder + '/' + name,
      type: 'file' as const,
      modifiedByAgent: false,
    })
    provider.listFileTree = async () => ({
      success: true,
      tree: {
        ...node('draft'),
        path: folder,
        type: 'directory',
        children: [node('draft.md'), node('demo.mp4')],
      },
    })
    let video = 'demo'
    provider.readDocumentAsset = async () => Buffer.from(video)
    const media = await snapshot(ref, { platform: 'zhihu', path: folder })
    const reopen = () =>
      snapshot(ref, { platform: 'zhihu', path: media.source, version: media.version })
    expect((await reopen()).manuscript).toEqual(media.manuscript)
    await expect(
      snapshot(ref, { platform: 'zhihu', path: 'other.md', version: media.version }),
    ).rejects.toThrow('不匹配')
    video = 'edit'
    await expect(reopen()).rejects.toThrow('draft/demo.mp4')
    active = localWorkspaceRef(result.root)
    await expect(check(media.root, media.source, media.version)).rejects.toThrow('draft/demo.mp4')
    content = '# 更新'
    await expect(recheck()).rejects.toThrow('已更新')
    owner.currentOwnerKey = 'second'
    await expect(recheck()).rejects.toThrow('账号')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
