/**
 * 后端工厂 — 根据配置创建对应的 IAgentBackend 实例
 */

import type { McpToolHost } from '../tools/tool-host.js'
import type { IAgentBackend, BackendConfig } from './types.js'
import {
  LocalClaudeCodeBackend,
  type AndroidAdbHost,
  type BrowserAutomationHost,
  type McpConfigComposer,
} from './local-claude-code-backend.js'
import { LocalCodexBackend } from './local-codex-backend.js'
import { CclinkAgentBackend } from './cclink-agent-backend.js'
import { OpenCodeBackend } from './opencode-backend'
import { AgyBackend } from './agy-backend'
import { ACP_PROFILES, LocalAcpBackend } from './local-acp-backend.js'

export interface BackendFactoryDeps {
  playwrightBridge: BrowserAutomationHost
  toolHost: McpToolHost
  mcpClientMgr: McpConfigComposer
  adbBridge: AndroidAdbHost
  agentDeviceAvailable?: () => boolean
}

/**
 * 创建 AI 后端实例
 *
 * @param config 后端配置
 * @param deps 共享依赖（MCP 工具、Playwright 等）
 */
export function createBackend(config: BackendConfig, deps: BackendFactoryDeps): IAgentBackend {
  switch (config.type) {
    case 'local-codex':
      return new LocalCodexBackend(deps.toolHost, config.codex.getWorkspacePath, {
        createUsageObserver: config.codex.createUsageObserver,
        codexHome: config.codex.codexHome,
      })
    case 'local-claude-code':
      return new LocalClaudeCodeBackend(
        deps.playwrightBridge,
        deps.toolHost,
        deps.mcpClientMgr,
        deps.adbBridge,
        {
          onRateLimit: config.claudeCode?.onRateLimit,
          credentialMode: config.claudeCode?.credentialMode,
          connection: config.claudeCode?.connection,
          claudeCodePath: config.claudeCode?.claudeCodePath,
          runtimeError: config.claudeCode?.runtimeError,
          runtimeErrorCode: config.claudeCode?.runtimeErrorCode,
          createUsageObserver: config.claudeCode?.createUsageObserver,
          claudeConfigDir: config.claudeCode?.claudeConfigDir,
          apiBaseUrl: config.claudeCode?.apiBaseUrl,
          apiKey: config.claudeCode?.apiKey,
          modelName: config.claudeCode?.modelName,
          getWorkspacePath: config.claudeCode?.getWorkspacePath,
          hostContext: config.claudeCode?.hostContext,
          agentDeviceAvailable: deps.agentDeviceAvailable,
        },
      )

    case 'local-opencode':
      return new OpenCodeBackend(config, deps.toolHost)
    case 'local-agy':
      return new AgyBackend(config, deps.toolHost)
    case 'local-acp':
      return new LocalAcpBackend({
        profile: ACP_PROFILES[config.acp.implementationId],
        workspaceRoot: config.acp.workspaceRoot,
      })

    case 'cclink-agent':
      return new CclinkAgentBackend(config.cclinkAgent)

    default:
      throw new Error(`未知的后端类型: ${(config as { type?: unknown }).type}`)
  }
}
