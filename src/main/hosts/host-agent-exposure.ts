/**
 * What local Agent runs may learn about hosts. HostService registers itself here so that prompt
 * assembly, process environments and the authorization broker read one source without importing
 * the service or receiving a password.
 */
export interface ProductionHosts {
  /** False when the catalog is unreadable: any remote command must then be confirmed. */
  known: boolean
  /** Display name when the ssh target (alias or address, without user) is a production host. */
  match(target: string): string | null
  any: boolean
}

export interface ProductionCodexHostCheck {
  known: boolean
  production: boolean
  hostName?: string
}

export interface HostAgentExposure {
  /** Only returns a short hint when the user is chatting inside the Hosts page workspace. */
  focusContext(workspacePath?: string): string
  environment(): Record<string, string>
  production(): ProductionHosts
  codexHostProduction?(machineId: string): ProductionCodexHostCheck
}

const none: ProductionHosts = { known: true, any: false, match: () => null }
let exposure: HostAgentExposure | null = null

export function registerHostAgentExposure(next: HostAgentExposure): () => void {
  exposure = next
  return () => {
    if (exposure === next) exposure = null
  }
}

/** Empty outside the Hosts page workspace. An unavailable catalog must not block a conversation. */
export function hostFocusContextForAgent(workspacePath?: string): string {
  try {
    return exposure?.focusContext(workspacePath) ?? ''
  } catch (error) {
    console.warn('[Hosts] 主机聚焦上下文不可用，本轮不提供:', String(error))
    return ''
  }
}

/** Password variables of hosts handed to AI. Only for processes that run Agent commands. */
export function hostEnvironmentForAgent(): Record<string, string> {
  try {
    return exposure?.environment() ?? {}
  } catch (error) {
    console.warn('[Hosts] 主机环境变量不可用，本轮不注入:', String(error))
    return {}
  }
}

export function productionHosts(): ProductionHosts {
  return exposure?.production() ?? none
}

export function productionCodexHost(machineId: string): ProductionCodexHostCheck {
  try {
    return exposure?.codexHostProduction?.(machineId) ?? { known: true, production: false }
  } catch {
    return { known: false, production: true }
  }
}
