import type { RemoteConversationDrafts } from './remote-conversation-drafts'
import { remoteDraftRequestSchema } from '../../shared/ipc/remote-conversation-drafts'
import { gitIpcContracts, type RemoteGitResult } from '../../shared/git'
import { captureForegroundWorkspace } from '../ipc/trusted-renderer-guard'
import { projectRemoteText } from './text-preview'
import { basename } from 'node:path'
import type { DocumentViews } from '../browser/document-views'
import { z } from 'zod'
import { bindIpcParser } from '../../shared/ipc/contract'
import { remoteIpc } from '../../shared/ipc/remote'
import {
  anyRemoteWorkspaceRefSchema,
  remoteWorkspacePathSchema,
} from '../../shared/ipc/workspace-ref-schema'
import { REMOTE_ERROR_CODE, type RemoteError } from '../../shared/remote-error'
import type { RemoteProvider, RemoteStatus } from '../../shared/remote-protocol'
import type { RemoteWorkspaceRef, RemoteWorkspaceTransport } from '../../shared/workspace-ref'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'

/**
 * Transport-neutral read calls of remote workspaces (ADR 0045 §2): status, diagnostics, file tree
 * and file read go to the provider of `ref.transport`. A provider that failed to start leaves only
 * its own workspaces unavailable. Writes stay with the CCLink IPC, which accepts CCLink refs only.
 */
const idSchema = z.string().trim().min(1).max(256)

export type RemoteProviderResolver = (
  transport: RemoteWorkspaceTransport,
) => RemoteProvider | null | undefined

const NO_CAPABILITIES: RemoteStatus['capabilities'] = {
  file: { tree: false, read: false, write: false, create: false, rename: false, delete: false },
  shell: { pty: false },
  agent: { session: false, stream: false },
}

function unavailableError(transport: RemoteWorkspaceTransport): RemoteError {
  return {
    layer: 'transport',
    code: REMOTE_ERROR_CODE.TRANSPORT_UNAVAILABLE,
    message: transport === 'codexhost' ? 'CodexHost 远程功能未能启动' : 'CCLink 远程功能未能启动',
    retryable: false,
  }
}

function unavailableStatus(ref: RemoteWorkspaceRef): RemoteStatus {
  return {
    ref,
    state: 'offline',
    compatibility: 'unknown',
    workspacePath: ref.path,
    capabilities: NO_CAPABILITIES,
    remoteError: unavailableError(ref.transport),
  }
}

export function registerRemoteProviderIpc(
  resolve: RemoteProviderResolver,
  guard: TrustedRendererGuard,
  documents?: () => DocumentViews | undefined,
): void {
  const reads = new Map<string, AbortController>()
  guard.ipcRegistrations?.onDispose(() => {
    for (const controller of reads.values()) controller.abort()
    reads.clear()
  })
  registerTrustedIpcContract(
    gitIpcContracts.readRemote,
    guard,
    async (event, input): Promise<RemoteGitResult> => {
      const current = captureForegroundWorkspace(guard, event)
      const ref = guard.workspaceActivation?.().ref
      const changed = { kind: 'error', code: 'changed' } as const
      if (!event.sender || ref?.kind !== 'remote' || !current(input.ref)) return changed
      const provider = resolve(ref.transport)
      if (!provider?.readGit) return { kind: 'error', code: 'unsupported' }
      const key = event.sender.id + '/' + input.action
      reads.get(key)?.abort()
      const controller = new AbortController()
      reads.set(key, controller)
      const cancel = () => controller.abort()
      const unsubscribe = guard.onWorkspaceChanged?.(cancel)
      event.sender.once('destroyed', cancel)
      try {
        const result = await provider.readGit({ ...input, ref }, controller.signal)
        return !controller.signal.aborted && current(ref) ? result : changed
      } catch {
        return { kind: 'error', code: 'failed' }
      } finally {
        unsubscribe?.()
        event.sender.removeListener('destroyed', cancel)
        if (reads.get(key) === controller) reads.delete(key)
      }
    },
  )
  const id = z.string().uuid()
  const file = z
    .object({ ref: anyRemoteWorkspaceRefSchema, path: remoteWorkspacePathSchema })
    .strict()
  const preview = file.extend({
    options: z
      .object({
        altiumLayer: z.string().max(256).optional(),
        altiumShowHidden: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  const owners = new WeakMap<Electron.WebContents, Set<RemoteProvider>>()
  const failure = (message: string) => ({ success: false as const, error: { message } })
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.preview, (args) => z.tuple([preview]).parse(args)),
    guard,
    async (event, input) => {
      const provider = resolve(input.ref.transport)
      if (!provider) return failure(unavailableError(input.ref.transport).message)
      if (!provider.preview) {
        if (input.options) return failure('当前设备不支持图层预览')
        const response = await provider.readFile({ ref: input.ref, path: input.path })
        if (!response.success || !response.file) {
          const message = response.error || '远程文件读取失败'
          return failure(
            message.includes('二进制') ? '当前连接只能读取文本，无法预览此二进制文件' : message,
          )
        }
        const { content, complete, sha256 } = response.file
        const rendered = complete
          ? await projectRemoteText(input.ref, input.path, content).catch(() => undefined)
          : undefined
        return {
          success: true as const,
          value: { kind: 'text' as const, text: content, complete, sha256, rendered },
        }
      }
      const sender = event.sender,
        owner = sender.id,
        frame = event.senderFrame
      let providers = owners.get(sender)
      if (!providers) {
        const active = new Set<RemoteProvider>()
        owners.set(sender, active)
        providers = active
        const close = () => {
          for (const item of active) item.closeMedia?.(owner)
          active.clear()
        }
        sender.on('did-start-navigation', (details) => {
          if (details.isMainFrame && !details.isSameDocument) close()
        })
        sender.on('render-process-gone', close)
        sender.once('destroyed', close)
      }
      providers.add(provider)
      try {
        const value = await provider.preview(input.ref, input.path, input.options, owner)
        if (sender.isDestroyed() || !frame || frame.detached || sender.mainFrame !== frame) {
          if (value.kind === 'stream') provider.closeMedia?.(owner, value.id)
          return failure('预览已关闭')
        }
        return { success: true as const, value }
      } catch {
        return failure('文件不可访问、已变化或超出工作空间，请重新读取')
      }
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.closeMedia, (args) =>
      z.tuple([z.object({ ref: anyRemoteWorkspaceRefSchema, id }).strict()]).parse(args),
    ),
    guard,
    (event, input) => resolve(input.ref.transport)?.closeMedia?.(event.sender.id, input.id),
  )
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.download, (args) => z.tuple([file]).parse(args)),
    guard,
    async (_event, input) => {
      const provider = resolve(input.ref.transport)
      if (!provider?.download) return failure('当前设备不支持下载')
      try {
        const value = await provider.download(input.ref, input.path, async () => {
          const { dialog } = await import('electron')
          const choice = await dialog.showSaveDialog({ defaultPath: basename(input.path) })
          return choice.canceled ? undefined : choice.filePath
        })
        return { success: true as const, value }
      } catch {
        return failure('下载失败，请检查文件范围、大小、版本和保存位置')
      }
    },
  )
  const size = z.number().int().min(0).max(32768)
  const rect = z.object({ x: size, y: size, width: size, height: size }).strict().nullable()
  const request = z.discriminatedUnion('action', [
    z
      .object({
        action: z.literal('open'),
        id,
        ref: anyRemoteWorkspaceRefSchema,
        path: remoteWorkspacePathSchema,
        text: z
          .string()
          .min(1)
          .max(2 * 1024 * 1024),
      })
      .strict(),
    z.object({ action: z.literal('bounds'), id, rect }).strict(),
    z.object({ action: z.literal('check'), id, assets: z.boolean().optional() }).strict(),
    z.object({ action: z.literal('close'), id }).strict(),
  ])
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.documentPreview, (args) => z.tuple([request]).parse(args)),
    guard,
    async (event, input) => {
      const views = documents?.()
      if (!views) return { ok: false as const, message: '隔离网页服务不可用' }
      return views.control(event.sender, input, resolve)
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.getStatus, (args) =>
      z.tuple([anyRemoteWorkspaceRefSchema]).parse(args),
    ),
    guard,
    (_event, ref) => resolve(ref.transport)?.getStatus(ref) ?? unavailableStatus(ref),
  )
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.diagnose, (args) =>
      z.tuple([anyRemoteWorkspaceRefSchema, z.union([idSchema, z.undefined()])]).parse(args),
    ),
    guard,
    async (_event, ref, sessionId) => {
      const provider = resolve(ref.transport)
      if (provider) return provider.diagnose(ref, sessionId)
      const status = unavailableStatus(ref)
      return { ref, generatedAt: Date.now(), status, checks: [], recentErrors: [] }
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.listFileTree, (args) =>
      z
        .tuple([
          z
            .object({
              ref: anyRemoteWorkspaceRefSchema,
              path: remoteWorkspacePathSchema.optional(),
              depth: z.number().int().min(0).max(3).optional(),
            })
            .strict(),
        ])
        .parse(args),
    ),
    guard,
    async (_event, request) => {
      const provider = resolve(request.ref.transport)
      if (provider) return provider.listFileTree(request)
      const remoteError = unavailableError(request.ref.transport)
      return { success: false, unavailable: true, error: remoteError.message, remoteError }
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.readFile, (args) =>
      z
        .tuple([
          z
            .object({
              ref: anyRemoteWorkspaceRefSchema,
              path: remoteWorkspacePathSchema,
              startLine: z.number().int().min(1).max(10_000_000).optional(),
              endLine: z.number().int().min(1).max(10_000_000).optional(),
            })
            .strict(),
        ])
        .parse(args),
    ),
    guard,
    async (_event, request) => {
      const provider = resolve(request.ref.transport)
      if (provider) return provider.readFile(request)
      const remoteError = unavailableError(request.ref.transport)
      return { success: false, unavailable: true, error: remoteError.message, remoteError }
    },
  )
}

export function registerRemoteConversationDraftIpc(
  conversationDrafts: RemoteConversationDrafts,
  guard: TrustedRendererGuard,
) {
  registerTrustedIpcContract(
    bindIpcParser(remoteIpc.conversationDrafts, (args) => {
      const request = remoteDraftRequestSchema.safeParse(args[0])
      if (args.length !== 1 || !request.success) throw Error('远程会话草稿格式无效或超过容量限制')
      return [request.data] as const
    }),
    guard,
    (_event, input) => conversationDrafts.access(input),
  )
}
