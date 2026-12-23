import { create } from 'zustand'
import type { ExternalMcpServer } from '@shared/ipc/agent'
import { useWorkspaceStore } from './workspace-store'

// Both surfaces project the same main-process list. A response from a previous
// workspace (or superseded read) cannot restore an old project's switches.
const useList = create<{ generation: number; servers?: ExternalMcpServer[] }>(() => ({
  generation: -1,
}))
let sequence = 0
export function useMcpServers() {
  const generation = useWorkspaceStore((s) => s.generation)
  return useList((s) => (s.generation === generation ? s.servers : undefined))
}
export async function refreshMcp() {
  const generation = useWorkspaceStore.getState().generation
  const request = ++sequence
  try {
    const servers = await window.cclinkStudio.agent.listMcpServers()
    if (request === sequence && generation === useWorkspaceStore.getState().generation)
      useList.setState({ generation, servers })
    return servers
  } catch (error) {
    if (request === sequence) useList.setState({ generation, servers: undefined })
    throw error
  }
}
export async function toggleMcp(server: ExternalMcpServer) {
  const updated = await window.cclinkStudio.agent.updateMcpServer(server.name, {
    enabled: !server.enabled,
  })
  if (!updated) throw Error('无法更新 MCP Server，检查当前本地项目')
  const latest = await refreshMcp()
  if (latest.find((s) => s.serverId === server.serverId)?.enabled !== !server.enabled)
    throw Error('请在普通本地项目中启停 MCP')
}
