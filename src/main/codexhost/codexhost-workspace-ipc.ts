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
  const pathSchema = z.string().min(1).max(4096)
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
    (_event, input) =>
      result(
        (provider) => provider.directories(input.machineId, input.path),
        '目录不存在、不可访问或超出本机主目录',
      ),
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
          .tuple([z.object({ ref: codexHostWorkspaceRefSchema, path: pathSchema }).strict()])
          .parse(args),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(
        (provider) => provider.preview(input.ref, input.path),
        '文件不可访问、已变化或超出工作空间，请重新读取',
      ),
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
