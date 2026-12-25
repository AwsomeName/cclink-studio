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

export interface HostAgentExposure {
  inventory(workspacePath?: string): string
  environment(): Record<string, string>
  production(): ProductionHosts
}

const none: ProductionHosts = { known: true, any: false, match: () => null }
let exposure: HostAgentExposure | null = null

export function registerHostAgentExposure(next: HostAgentExposure): () => void {
  exposure = next
  return () => {
    if (exposure === next) exposure = null
  }
}

/** Empty when no host is handed to AI. An unavailable catalog must not block a conversation. */
export function hostInventoryForAgent(workspacePath?: string): string {
  try {
    return exposure?.inventory(workspacePath) ?? ''
  } catch (error) {
    console.warn('[Hosts] 主机清单不可用，本轮不提供:', String(error))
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
