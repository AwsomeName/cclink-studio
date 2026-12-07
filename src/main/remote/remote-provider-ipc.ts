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
): void {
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
