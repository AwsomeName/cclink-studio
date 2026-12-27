import type { RuntimeResourceComponentId } from '../../shared/ipc/runtime-components'
import { runtimeComponentsIpcContracts } from '../../shared/ipc/runtime-components-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { RuntimeComponentManager } from './runtime-component-manager'
import type { ExternalToolService } from '../external-tools/external-tool-service'

export interface RuntimeComponentsIpcDependencies {
  beginManagedClaudeMutation?: () => (() => void) | null | Promise<(() => void) | null>
  isManagedClaudeSelected?: () => boolean
  /** Runs under the same configuration lock as installation. */
  activateManagedClaude?: (version: string) => Promise<void>
  /** Releases active runtime leases before uninstalling a domain-managed resource. */
  beforeUninstallRuntimeResource?: (componentId: RuntimeResourceComponentId) => Promise<void>
  /** Detection of third-party programs Studio uses but does not ship. */
  externalTools?: ExternalToolService
}

export function registerRuntimeComponentsIpc(
  manager: RuntimeComponentManager,
  trustedRendererGuard: TrustedRendererGuard,
  dependencies: RuntimeComponentsIpcDependencies = {},
): void {
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.openCode,
    trustedRendererGuard,
    async (_event, input) => {
      if (input.action === 'open') {
        const { shell } = await import('electron')
        const pages = {
          keys: 'https://platform.openai.com/api-keys',
          usage: 'https://platform.openai.com/usage',
          credits: 'https://platform.openai.com/settings/organization/billing/credit-grants',
        }
        await shell.openExternal(pages[input.page])
        return manager.openCode.action({ action: 'status' })
      }
      return manager.openCode.action(input)
    },
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.getManagedClaudeStatus,
    trustedRendererGuard,
    () => manager.getManagedClaudeStatus(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.checkManagedClaude,
    trustedRendererGuard,
    () => manager.checkManagedClaude(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.installManagedClaude,
    trustedRendererGuard,
    () =>
      withManagedClaudeMutationLock(manager, dependencies, () =>
        installAndActivate(manager, dependencies, false),
      ),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.repairManagedClaude,
    trustedRendererGuard,
    () =>
      withManagedClaudeMutationLock(manager, dependencies, () =>
        installAndActivate(manager, dependencies, true),
      ),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.uninstallManagedClaude,
    trustedRendererGuard,
    () =>
      withManagedClaudeMutationLock(manager, dependencies, () => {
        if (dependencies.isManagedClaudeSelected?.()) {
          return Promise.resolve({
            success: false,
            status: manager.getManagedClaudeStatus(),
            error: 'COMPONENT_IN_USE: 请先在 Agent 设置中切换到系统或自定义 Runtime',
          })
        }
        return manager.uninstallManagedClaude()
      }),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.getManagedClaudeSdkStatus,
    trustedRendererGuard,
    () => manager.getManagedClaudeSdkStatus(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.checkManagedClaudeSdk,
    trustedRendererGuard,
    () => manager.checkManagedClaudeSdk(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.installManagedClaudeSdk,
    trustedRendererGuard,
    () => manager.installManagedClaudeSdk(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.repairManagedClaudeSdk,
    trustedRendererGuard,
    () =>
      withManagedClaudeSdkMutationLock(manager, dependencies, () =>
        manager.repairManagedClaudeSdk(),
      ),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.uninstallManagedClaudeSdk,
    trustedRendererGuard,
    () =>
      withManagedClaudeSdkMutationLock(manager, dependencies, () =>
        manager.uninstallManagedClaudeSdk(),
      ),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.listRuntimeResources,
    trustedRendererGuard,
    () => manager.listRuntimeResources(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.checkRuntimeResource,
    trustedRendererGuard,
    (_event, componentId) => manager.checkRuntimeResource(componentId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.installRuntimeResource,
    trustedRendererGuard,
    (_event, componentId) => manager.installRuntimeResource(componentId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.cancelRuntimeResourceInstall,
    trustedRendererGuard,
    (_event, componentId) => manager.cancelRuntimeResourceInstall(componentId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.repairRuntimeResource,
    trustedRendererGuard,
    async (_event, componentId) => {
      await dependencies.beforeUninstallRuntimeResource?.(componentId)
      return manager.repairRuntimeResource(componentId)
    },
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.uninstallRuntimeResource,
    trustedRendererGuard,
    async (_event, componentId) => {
      await dependencies.beforeUninstallRuntimeResource?.(componentId)
      return manager.uninstallRuntimeResource(componentId)
    },
  )
  const externalTools = dependencies.externalTools
  if (!externalTools) return
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.listExternalTools,
    trustedRendererGuard,
    () => externalTools.list(),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.checkExternalTool,
    trustedRendererGuard,
    (_event, toolId) => externalTools.check(toolId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.chooseExternalToolPath,
    trustedRendererGuard,
    (_event, toolId) => externalTools.choosePath(toolId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.openExternalToolWebsite,
    trustedRendererGuard,
    (_event, toolId) => externalTools.openWebsite(toolId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.installExternalTool,
    trustedRendererGuard,
    (_event, toolId) => externalTools.install(toolId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.cancelExternalToolInstall,
    trustedRendererGuard,
    (_event, toolId) => externalTools.cancelInstall(toolId),
  )
  registerTrustedIpcContract(
    runtimeComponentsIpcContracts.uninstallExternalTool,
    trustedRendererGuard,
    (_event, toolId) => externalTools.uninstall(toolId),
  )
}

async function installAndActivate(
  manager: RuntimeComponentManager,
  dependencies: RuntimeComponentsIpcDependencies,
  repair: boolean,
): Promise<Awaited<ReturnType<RuntimeComponentManager['installManagedClaude']>>> {
  if (!dependencies.activateManagedClaude) {
    return {
      success: false,
      status: manager.getManagedClaudeStatus(),
      error: 'RUNTIME_UNAVAILABLE: Claude Code 启用服务未初始化，请重启 Studio 后重试。',
    }
  }
  const sdkResult = repair
    ? await manager.repairManagedClaudeSdk()
    : await manager.installManagedClaudeSdk()
  if (!sdkResult.success) {
    return {
      success: false,
      status: manager.getManagedClaudeStatus(),
      error: sdkResult.error ?? 'Claude 适配组件安装失败',
    }
  }
  const result = repair ? await manager.repairManagedClaude() : await manager.installManagedClaude()
  if (!result.success) return result
  try {
    const version = result.status.constrainedVersion
    if (!version || !result.status.installedVersions.includes(version)) {
      throw new Error('安装结果中缺少已验证的 Claude Code 版本')
    }
    await dependencies.activateManagedClaude(version)
    return result
  } catch (error) {
    return {
      ...result,
      success: false,
      error: `Claude Code 已安装，但启用失败：${error instanceof Error ? error.message : String(error)}。请点击“启用 Studio 版本”重试。`,
    }
  }
}

async function withManagedClaudeSdkMutationLock(
  manager: RuntimeComponentManager,
  dependencies: RuntimeComponentsIpcDependencies,
  operation: () => ReturnType<RuntimeComponentManager['repairManagedClaudeSdk']>,
): Promise<Awaited<ReturnType<RuntimeComponentManager['repairManagedClaudeSdk']>>> {
  const release = dependencies.beginManagedClaudeMutation
    ? await dependencies.beginManagedClaudeMutation()
    : () => undefined
  if (!release) {
    return {
      success: false,
      status: manager.getManagedClaudeSdkStatus(),
      error: 'COMPONENT_IN_USE: Agent 正在响应，请在任务结束后重试',
    }
  }
  try {
    return await operation()
  } finally {
    release()
  }
}

async function withManagedClaudeMutationLock(
  manager: RuntimeComponentManager,
  dependencies: RuntimeComponentsIpcDependencies,
  operation: () => ReturnType<RuntimeComponentManager['repairManagedClaude']>,
): Promise<Awaited<ReturnType<RuntimeComponentManager['repairManagedClaude']>>> {
  const release = dependencies.beginManagedClaudeMutation
    ? await dependencies.beginManagedClaudeMutation()
    : () => undefined
  if (!release) {
    return {
      success: false,
      status: manager.getManagedClaudeStatus(),
      error: 'COMPONENT_IN_USE: Agent 正在响应，请在任务结束后重试',
    }
  }
  try {
    return await operation()
  } finally {
    release()
  }
}
