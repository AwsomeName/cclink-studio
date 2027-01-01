import { realpath, mkdir, lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { assetKind, ASSET_LIBRARY } from '../../shared/promotion-assets'
import { manuscriptRoot } from '../../shared/promotion-writing'
import { promotionTopicsIpc } from '../../shared/promotion-topics'
import { remoteFiles } from '../../shared/promotion-remote'
import { manuscriptPlatforms } from '../../shared/article-publishing/submission'
import { bindIpcParser } from '../../shared/ipc/contract'
import { anyRemoteWorkspaceRefSchema } from '../../shared/ipc/remote-workspace-ref-schema'
import { workspaceRefKey, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { RemoteProviderResolver } from '../remote/remote-provider-ipc'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import {
  captureForegroundWorkspace,
  registerTrustedIpcContract,
} from '../ipc/trusted-renderer-guard'
import { inspectManuscript } from '../article-publishing/manuscript'
import { isEnoent, withFeatureLock, readRegularTextStrict } from '../fs/product-fs-guard'
import {
  binary,
  recheckPublication,
  freezePublication,
  publicationsDir,
  sha,
} from './remote-publication'

export function registerRemotePromotion(
  runtime: CclinkStudioRuntimeState,
  home: string,
  resolve: RemoteProviderResolver,
) {
  const guard = runtime.trustedRendererGuard!
  if (!guard) throw Error('远程宣发需要工作空间授权')
  const identity = (ref: RemoteWorkspaceRef) =>
    JSON.stringify([
      runtime.localIdentityService?.currentOwnerKey,
      ref.transport === 'cclink' ? runtime.cclinkAuthService?.currentSession().user?.id : null,
      workspaceRefKey(ref),
      ref.path,
    ])
  const originFile = '.remote-source.json'
  function scope(event: Electron.IpcMainInvokeEvent, ref: RemoteWorkspaceRef) {
    const active = captureForegroundWorkspace(guard, event)
    const original = identity(ref)
    const check = () => {
      if (!active(ref) || identity(ref) !== original) throw Error('项目或账号已切换')
    }
    check()
    function provider() {
      const service = resolve(ref.transport)
      if (!service) throw Error('远程服务不可用')
      return service
    }
    async function project(create: boolean) {
      const base = await realpath(home)
      const root = join(base, publicationsDir, sha(original))
      return withFeatureLock(root, async () => {
        for (const dir of [join(base, publicationsDir), root]) {
          check()
          if (create)
            await mkdir(dir, { mode: 0o700 }).catch((e) => {
              if (e.code !== 'EEXIST') throw e
            })
          const info = await lstat(dir).catch((e) => {
            if (!isEnoent(e)) throw e
            return null
          })
          if (!info) return { root, id: null }
          if (!info.isDirectory() || (await realpath(dir)) !== dir) throw Error('本机快照目录无效')
        }
        check()
        if (create) {
          const existing = await readRegularTextStrict(root, [], originFile)
          if (existing === null) {
            check()
            await writeFile(
              join(root, originFile),
              JSON.stringify({
                kind: ref.kind,
                transport: ref.transport,
                endpointId: ref.endpointId,
                workspaceId: ref.workspaceId,
                path: ref.path,
              }),
              { flag: 'wx', mode: 0o600 },
            )
          } else if (identity(anyRemoteWorkspaceRefSchema.parse(JSON.parse(existing))) !== original)
            throw Error('远程稿件来源不匹配')
        }
        const id = await runtime.workspaceStateService?.getLocalProjectId(root)
        if (!id) throw Error('无法登记本机快照项目')
        check()
        runtime.fileService?.registerKnownWorkspaces(event.sender.id, [root])
        return { root, id }
      })
    }
    return { check, project, provider }
  }
  const path = z.string().min(1).max(4096)
  registerTrustedIpcContract(
    bindIpcParser(promotionTopicsIpc.assetHash, (args) =>
      z.tuple([anyRemoteWorkspaceRefSchema, path]).parse(args),
    ),
    guard,
    async (event, ref, name) => {
      const { provider, check } = scope(event, ref)
      const service = provider()
      const parts = name.split('/')
      if (
        !(
          (parts[0] === ASSET_LIBRARY && parts.length === 3) ||
          (parts[0] === manuscriptRoot && parts.length === 4)
        ) ||
        !assetKind(parts.at(-1)!)
      )
        throw Error('素材路径无效')
      const bytes = await binary(
        service,
        ref,
        remoteFiles(ref, service, check).absolute(name),
        64 * 1024 * 1024,
        check,
      )
      check()
      return { hash: sha(bytes), size: bytes.byteLength }
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(promotionTopicsIpc.snapshot, (args) =>
      z
        .tuple([
          anyRemoteWorkspaceRefSchema,
          z.strictObject({
            path,
            platform: z.enum(manuscriptPlatforms),
            version: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
          }),
        ])
        .parse(args),
    ),
    guard,
    async (event, ref, selection) => {
      const { check, project, provider } = scope(event, ref)
      const { root, id } = await project(true)
      if (!id) throw Error('快照目录不可用')
      const data = selection.version
        ? await recheckPublication(root, provider(), ref, selection.path, selection.version, check)
        : await freezePublication(root, provider(), ref, selection.path, check)
      const manuscript = await inspectManuscript(root, id, data.target, selection.platform)
      check()
      return { root, manuscript, source: data.source, version: data.version }
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(promotionTopicsIpc.history, (args) =>
      z.tuple([anyRemoteWorkspaceRefSchema]).parse(args),
    ),
    guard,
    async (event, ref) => {
      const { project, check } = scope(event, ref)
      const { root, id } = await project(false)
      check()
      const result = id ? runtime.webAffairService?.getProjectSnapshot(id) : null
      if (id && !result?.success) throw Error(result?.error.message || '投稿记录暂不可用')
      const affairs = result?.success
        ? result.data.affairs.filter(
            (a) =>
              a.workspaceRef.kind === 'local' &&
              a.workspaceRef.path === root &&
              a.submission &&
              (a.articlePublishing || a.phoneDelivery),
          )
        : []
      return {
        root,
        snapshot: {
          schemaVersion: 9 as const,
          revision: result?.success ? result.data.revision : 0,
          workspaceId: id ?? '',
          affairs,
          unassignedAffairs: [],
          unassignedAffairCount: 0,
        },
      }
    },
  )

  // Recheck the original when the local publishing page regains focus, saves or starts.
  return async (root: string, source: string, version: string) => {
    const workspace = runtime.workspaceStateService
    const active = workspace?.getActivation()
    if (!workspace || active?.ref.kind !== 'local' || active.ref.path !== root)
      throw Error('投稿项目已切换')
    const base = await realpath(home)
    if ((await realpath(root)) !== root) throw Error('快照目录已变化')
    const saved = await readRegularTextStrict(root, [], originFile)
    if (!saved) throw Error('缺少远程稿件来源，请回到原项目重新选择')
    const ref = anyRemoteWorkspaceRefSchema.parse(JSON.parse(saved))
    const check = () => {
      workspace.assertActivation(active)
      if (root !== join(base, publicationsDir, sha(identity(ref))))
        throw Error('远程稿件与当前账号或项目不匹配')
    }
    check()
    const provider = resolve(ref.transport)
    if (!provider) throw Error('远程服务不可用，无法复核原稿')
    await recheckPublication(root, provider, ref, source, version, check)
  }
}
