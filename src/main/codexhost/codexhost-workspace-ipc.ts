import { FolderError } from './codexhost-folder-browser'
import { codexHostWorkspaceRefSchema } from '../../shared/ipc/workspace-ref-schema'
import { z } from 'zod'
import {
  cloneOptionsSchema,
  cancelCloneSchema,
  remoteCloneSchema,
} from '../../shared/git/remote-clone'
import {
  MAX_CODEXHOST_ATTACHMENT_BYTES,
  type CodexHostWorkspaceResult,
} from '../../shared/codexhost-workspace'
import type { FileService } from '../fs/file-service'
import { bindIpcParser } from '../../shared/ipc/contract'
import { codexHostWorkspaceIpc } from '../../shared/ipc/codexhost-workspace'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { CodexHostError } from './codexhost-client'
import type { CodexHostRemoteProvider } from './codexhost-remote-provider'

const invalid = () => ({
  success: false as const,
  error: { code: 'INVALID_INPUT', message: '参数无效' },
})

/** Machine and project picker for CodexHost remote workspaces (ADR 0045). Never returns tokens. */
export function registerCodexHostWorkspaceIpc(
  getProvider: () => CodexHostRemoteProvider | null,
  guard: TrustedRendererGuard,
  prepareMachine?: (id: string) => Promise<void> | undefined,
  getFiles?: () => Pick<FileService, 'withAccess' | 'readLocalAttachment'> | null | undefined,
): void {
  const watched = new WeakSet<Electron.WebContents>()
  function watch(sender: Electron.WebContents) {
    const owner = sender.id
    if (!watched.has(sender)) {
      watched.add(sender)
      const close = () => {
        getProvider()?.closeDirectories(owner)
        getProvider()?.firstClone.close(owner)
      }
      sender.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) close()
      })
      sender.on('render-process-gone', close)
      sender.once('destroyed', close)
    }
  }
  async function result<T>(
    action: (provider: CodexHostRemoteProvider) => T | Promise<T>,
    fallback?: string,
  ): Promise<CodexHostWorkspaceResult<T>> {
    const provider = getProvider()
    if (!provider) {
      return {
        success: false,
        error: { code: 'UNAVAILABLE', message: 'CodexHost 远程功能未能启动' },
      }
    }
    try {
      return { success: true, value: await action(provider) }
    } catch (error) {
      // Messages come from Studio validation and CodexHost error mapping; never tokens.
      if (error instanceof FolderError)
        return { success: false, error: { code: error.code, message: error.message } }
      if (error instanceof CodexHostError) {
        return {
          success: false,
          error: {
            code: error.code,
            message: fallback ?? error.message,
            ...(error.detail.networkCode ? { networkCode: error.detail.networkCode } : {}),
            ...(error.detail.retryAfterSec !== undefined
              ? { retryAfterSec: error.detail.retryAfterSec }
              : {}),
          },
        }
      }
      const message = fallback ?? (error instanceof Error ? error.message : '操作失败')
      return { success: false, error: { code: 'CODEXHOST_WORKSPACE_FAILED', message } }
    }
  }
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.cloneOptions,
      (args) => z.tuple([cloneOptionsSchema]).parse(args),
      invalid,
    ),
    guard,
    (event, input) =>
      result(async (provider) => {
        watch(event.sender)
        return provider.firstClone.options(input.machineId)
      }, '暂时无法检查远端克隆条件'),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.cloneProject,
      (args) => z.tuple([remoteCloneSchema]).parse(args),
      invalid,
    ),
    guard,
    (event, input) => {
      const provider = getProvider()
      if (!provider)
        return {
          success: false as const,
          error: { code: 'UNAVAILABLE', message: '远端服务尚未就绪' },
        }
      watch(event.sender)
      return provider.firstClone.start(event.sender.id, input)
    },
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.cancelClone,
      (args) => z.tuple([cancelCloneSchema]).parse(args),
      invalid,
    ),
    guard,
    (event, input) =>
      result((provider) => {
        provider.firstClone.close(event.sender.id, input.requestId)
        return null
      }),
  )
  registerTrustedIpcContract(
    bindIpcParser(codexHostWorkspaceIpc.listMachines, (args) => z.tuple([]).parse(args), invalid),
    guard,
    () => result((provider) => provider.listMachines()),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.listProjects,
      (args) => z.tuple([z.object({ machineId: z.string().uuid() }).strict()]).parse(args),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(async (provider) => {
        await prepareMachine?.(input.machineId)
        return provider.listProjects(input.machineId)
      }),
  )
  const pathSchema = z.string().min(1).max(4096)
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.prepareOpen,
      (args) =>
        z
          .tuple([z.object({ machineId: z.string().uuid(), path: pathSchema }).strict()])
          .parse(args),
      invalid,
    ),
    guard,
    (event, input) =>
      result(async (provider) => {
        await prepareMachine?.(input.machineId)
        watch(event.sender)
        return provider.prepareOpen(input.machineId, input.path, event.sender.id)
      }, '无法确认远端文件夹，请检查连接与路径后重试'),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.directories,
      (args) =>
        z
          .tuple([z.object({ machineId: z.string().uuid(), path: pathSchema }).strict()])
          .parse(args),
      invalid,
    ),
    guard,
    (event, input) =>
      result((provider) => {
        watch(event.sender)
        return provider.directories(input.machineId, input.path, event.sender.id)
      }, '目录读取失败，请检查连接后重试。'),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.closeDirectories,
      (args) => z.tuple([]).parse(args),
      invalid,
    ),
    guard,
    (event) =>
      result((provider) => {
        provider.closeDirectories(event.sender.id)
        return null
      }),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.attachFile,
      (args) =>
        z
          .tuple([z.object({ ref: codexHostWorkspaceRefSchema, path: pathSchema }).strict()])
          .parse(args),
      invalid,
    ),
    guard,
    (event, input) =>
      result(async (provider) => {
        const files = getFiles?.()
        if (!files) throw new Error('本机文件服务尚未就绪')
        const { name, buffer } = await files.withAccess({ rendererId: event.sender.id }, () =>
          files.readLocalAttachment(input.path, MAX_CODEXHOST_ATTACHMENT_BYTES),
        )
        return provider.attachFile(input.ref, name, buffer)
      }),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.search,
      (args) =>
        z
          .tuple([
            z
              .object({
                ref: codexHostWorkspaceRefSchema,
                query: z.string().trim().min(1).max(512),
              })
              .strict(),
          ])
          .parse(args),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(
        (provider) => provider.search(input.ref, input.query),
        '搜索失败，请确认主机在线并刷新文件树',
      ),
  )
}
