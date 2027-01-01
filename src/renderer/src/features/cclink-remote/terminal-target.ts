import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { deviceAvailable } from './remote-message-queue-state'
import { selectRemoteComposerSession, useCclinkStore } from '../../stores/cclink-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import type { AgentMountedResource } from '../../types'
import { remoteSendBlocked, useBoundTab } from '../agent-conversations/bound-tab-context'

export function cclinkTerminalTarget(
  workspaceRef: RemoteWorkspaceRef,
  conversationId: string | null,
  scopeKey: string,
  available: boolean,
  current: () => boolean,
) {
  const { remoteStatus } = useWorkspaceStore.getState()
  const reason = () =>
    !available
      ? '设备离线，重连后再挂载'
      : remoteStatus?.capabilities.shell?.terminalRead === true
        ? undefined
        : '设备不支持读取终端，请升级远程 Agent 或手动分享选区'
  return {
    workspaceRef,
    conversationId,
    scopeKey,
    endpointName: remoteStatus?.endpointName || workspaceRef.endpointId,
    mounted: useCclinkStore.getState().remoteTerminalMounts[scopeKey] ?? [],
    getDraft: () => useCclinkStore.getState().remoteAgentDrafts[scopeKey] ?? '',
    updateMounts: (change: (items: AgentMountedResource[]) => AgentMountedResource[]) =>
      useCclinkStore.setState((state) => {
        const next = change(state.remoteTerminalMounts[scopeKey] ?? [])
        const missing = state.remoteMissingAttachments[scopeKey]
        return {
          ...(missing?.missingTerminal &&
            next.some((i) => i.ref.terminalMount) && {
              remoteMissingAttachments: {
                ...state.remoteMissingAttachments,
                [scopeKey]: { missingImages: missing.missingImages },
              },
            }),
          remoteTerminalMounts: {
            ...state.remoteTerminalMounts,
            [scopeKey]: next,
          },
        }
      }),
    unavailable: reason(),
    canMount: () => !reason() && current(),
    canCommit: () => !useCclinkStore.getState().remoteMessageQueues[scopeKey]?.dispatchId,
    limit: 8,
    confirmsRevoke: true,
  }
}
export function cclinkSideTerminalTarget(ref: RemoteWorkspaceRef) {
  const workspace = captureActiveWorkspaceTarget()
  const binding = useBoundTab.getState()
  const session = () => selectRemoteComposerSession(useCclinkStore.getState(), ref)?.id ?? null
  const id = session()
  const key = remoteAgentComposerKey(ref, id)
  const available = () => {
    const state = useCclinkStore.getState()
    const status = useWorkspaceStore.getState().remoteStatus
    return (
      deviceAvailable(state, ref) &&
      status?.state === 'online' &&
      status.compatibility !== 'upgrade-required' &&
      status.capabilities.agent.session &&
      status.capabilities.agent.stream &&
      !remoteSendBlocked(ref, id) &&
      state.selectedSessionId === id
    )
  }
  return cclinkTerminalTarget(
    ref,
    id,
    key,
    available(),
    () =>
      isWorkspaceTargetCurrent(workspace) &&
      binding === useBoundTab.getState() &&
      session() === id &&
      available() &&
      useWorkspaceStore.getState().remoteStatus?.capabilities.shell?.terminalRead === true,
  )
}
