import { FolderError } from './codexhost-folder-browser'
import { dialog } from 'electron'
import { basename } from 'node:path'
import { codexHostWorkspaceRefSchema } from '../../shared/ipc/workspace-ref-schema'
import { z } from 'zod'
import type { CodexHostWorkspaceResult } from '../../shared/codexhost-workspace'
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
): void {
  const watched = new WeakSet<Electron.WebContents>()
  function watch(sender: Electron.WebContents) {
    const owner = sender.id
    if (!watched.has(sender)) {
      watched.add(sender)
      const close = () => {
        getProvider()?.closeDirectories(owner)
        getProvider()?.media.close(owner)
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
    (_event, input) => result((provider) => provider.listProjects(input.machineId)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.closeMedia,
      (args) => z.tuple([z.string().uuid()]).parse(args),
      invalid,
    ),
    guard,
    (event, id) =>
      result((provider) => {
        provider.media.close(event.sender.id, id)
        return null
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
      result((provider) => {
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
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.preview,
      (args) =>
        z
          .tuple([
            z
              .object({
                ref: codexHostWorkspaceRefSchema,
                path: pathSchema,
                options: z
                  .object({
                    altiumLayer: z.string().max(256).optional(),
                    altiumShowHidden: z.boolean().optional(),
                  })
                  .strict()
                  .optional(),
              })
              .strict(),
          ])
          .parse(args),
      invalid,
    ),
    guard,
    (event, input) =>
      result(async (provider) => {
        const sender = event.sender
        if (!sender) return provider.preview(input.ref, input.path, input.options)
        const owner = sender.id
        const frame = event.senderFrame
        watch(sender)
        const value = await provider.preview(input.ref, input.path, input.options, owner)
        if (
          value.kind === 'media' &&
          (sender.isDestroyed() || !frame || frame.detached || sender.mainFrame !== frame)
        )
          provider.media.close(owner, value.id)
        return value
      }, '文件不可访问、已变化或超出工作空间，请重新读取'),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.download,
      (args) =>
        z
          .tuple([z.object({ ref: codexHostWorkspaceRefSchema, path: pathSchema }).strict()])
          .parse(args),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(
        (provider) =>
          provider.download(input.ref, input.path, async () => {
            const choice = await dialog.showSaveDialog({ defaultPath: basename(input.path) })
            return choice.canceled ? undefined : choice.filePath
          }),
        '下载失败，请确认文件位于工作空间内、未变化、大小在 64 MiB 以内且保存位置可写',
      ),
  )
}
