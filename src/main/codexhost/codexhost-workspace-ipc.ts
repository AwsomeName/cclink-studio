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
      const message = error instanceof Error ? error.message : '操作失败'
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
}
