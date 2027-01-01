import { credentialsIpcContracts as credentialsIpc } from '../../shared/ipc/credentials-contract'
import type {
  CredentialFieldResult,
  CredentialMetadataResult,
  CredentialOperationResult,
  CredentialServiceStatus,
} from '../../shared/ipc/credentials'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CredentialService } from './credential-service'

import { SEARCH_CREDENTIAL_PREFIX } from '../../shared/web-search/web-search-types'
import { linkPrefix } from '../../shared/model-connections'
import { OPEN_CODE_KEY } from '../../shared/opencode'
export type AgentCredentialMutation = (
  run: () => Promise<CredentialServiceStatus>,
) => Promise<CredentialOperationResult>

export function registerCredentialsIpc(
  credentialService: CredentialService,
  trustedRendererGuard: TrustedRendererGuard,
  mutateAgentCredentials: AgentCredentialMutation = async () => ({
    success: false,
    error: 'Agent 配置管理尚未就绪，请稍后重试',
  }),
): void {
  const hint = (id: string, fallback: string) =>
    id.startsWith('extension:google-drive:')
      ? '请在 设置 → 素材与云服务 → Google Drive 管理'
      : fallback
  const protectedId = (id: string) =>
    id.startsWith('extension:google-drive:') ||
    id.startsWith('extension:cloudflare:') ||
    id.startsWith(SEARCH_CREDENTIAL_PREFIX) ||
    id === OPEN_CODE_KEY ||
    id.startsWith(linkPrefix) ||
    (!!credentialService.connections &&
      (id === 'agent:default' || id === 'extension:deepseek-search:default'))
  registerTrustedIpcContract(
    credentialsIpc.connections,
    trustedRendererGuard,
    async (_event, input) => {
      try {
        const service = credentialService.connections
        if (!service) throw Error('连接服务未就绪')
        if (input.action === 'open') {
          const urls = {
            deepseek: {
              keys: 'https://platform.deepseek.com/api_keys',
              usage: 'https://platform.deepseek.com/usage',
            },
            openai: {
              keys: 'https://platform.openai.com/api-keys',
              usage: 'https://platform.openai.com/usage',
            },
            anthropic: {
              keys: 'https://console.anthropic.com/settings/keys',
              usage: 'https://console.anthropic.com/settings/usage',
            },
            'opencode-go': {
              keys: 'https://opencode.ai/console',
              usage: 'https://opencode.ai/console',
            },
          }
          await (await import('electron')).shell.openExternal(urls[input.provider][input.page])
        }
        return { success: true as const, state: await service.action(input) }
      } catch (e) {
        return { success: false as const, error: e instanceof Error ? e.message : '连接操作失败' }
      }
    },
  )
  const mutate = (id: string, run: () => Promise<CredentialServiceStatus>) =>
    protectedId(id)
      ? Promise.resolve({
          success: false as const,
          error: hint(id, '请在服务商与密钥中管理此密钥'),
        })
      : id === 'agent:default' || id === 'agent:acp:codex'
        ? mutateAgentCredentials(run)
        : operation(run)
  registerTrustedIpcContract(credentialsIpc.getStatus, trustedRendererGuard, () =>
    credentialService.getStatus(),
  )

  registerTrustedIpcContract(
    credentialsIpc.listMetadata,
    trustedRendererGuard,
    async (): Promise<CredentialMetadataResult> => ({
      success: true,
      metadata: credentialService.listMetadata(),
      status: credentialService.getStatus(),
    }),
  )

  registerTrustedIpcContract(
    credentialsIpc.set,
    trustedRendererGuard,
    async (_event, input): Promise<CredentialOperationResult> =>
      mutate(input.id, () => credentialService.setCredential(input)),
  )

  registerTrustedIpcContract(
    credentialsIpc.revealField,
    trustedRendererGuard,
    async (_event, id, field): Promise<CredentialFieldResult> => {
      try {
        if (protectedId(id)) throw Error(hint(id, '模型密钥不支持回显'))
        return {
          success: true,
          value: credentialService.revealField(id, field),
          status: credentialService.getStatus(),
        }
      } catch (error) {
        return failure(error, credentialService)
      }
    },
  )

  registerTrustedIpcContract(
    credentialsIpc.copyField,
    trustedRendererGuard,
    async (_event, id, field): Promise<CredentialOperationResult> =>
      operation(async () => {
        if (protectedId(id)) throw Error(hint(id, '模型密钥不支持复制'))
        credentialService.copyField(id, field)
        return credentialService.getStatus()
      }),
  )

  registerTrustedIpcContract(
    credentialsIpc.remove,
    trustedRendererGuard,
    async (_event, id): Promise<CredentialOperationResult> =>
      mutate(id, () => credentialService.removeCredential(id)),
  )

  registerTrustedIpcContract(
    credentialsIpc.clearAll,
    trustedRendererGuard,
    async (): Promise<CredentialOperationResult> =>
      credentialService.connections?.busy
        ? { success: false, error: '有连接正在使用' }
        : mutateAgentCredentials(() => credentialService.clearAll()),
  )

  registerTrustedIpcContract(
    credentialsIpc.removeLegacyFiles,
    trustedRendererGuard,
    async (): Promise<CredentialOperationResult> =>
      operation(() => credentialService.removeLegacyFiles()),
  )

  registerTrustedIpcContract(
    credentialsIpc.openDirectory,
    trustedRendererGuard,
    async (): Promise<CredentialOperationResult> =>
      operation(async () => {
        await credentialService.openDirectory()
        return credentialService.getStatus()
      }),
  )

  registerTrustedIpcContract(
    credentialsIpc.reload,
    trustedRendererGuard,
    async (): Promise<CredentialOperationResult> => {
      if (credentialService.connections?.busy) return { success: false, error: '有连接正在使用' }
      const result = await mutateAgentCredentials(() => credentialService.reload())
      if (!result.success || !result.status) return result
      const status = result.status
      if (status.status !== 'ready' && status.status !== 'conflict') {
        return {
          success: false,
          error: status.message ?? '本地凭证文件重新加载失败',
          status,
        }
      }
      return { success: true, status }
    },
  )
}

async function operation(
  run: () => Promise<ReturnType<CredentialService['getStatus']>>,
): Promise<CredentialOperationResult> {
  try {
    return { success: true, status: await run() }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function failure(error: unknown, credentialService: CredentialService): CredentialFieldResult {
  return {
    success: false,
    error: error instanceof Error ? error.message : String(error),
    status: credentialService.getStatus(),
  }
}
