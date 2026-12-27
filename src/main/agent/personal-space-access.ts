import { ordinaryAgentChat } from '../../shared/agent-handoff'
import { realpath } from 'node:fs/promises'
import type { WorkspaceRef } from '../../shared/workspace-ref'
import { isOwnerConversationId } from '../../shared/owner/profile'
import type { AgentSendMessageContext } from './message-context'
import type { MachineAccessGrant } from '../agent-core/tools/types'
import { resolveProjectedSymlinkTarget } from '../fs/projected-realpath'

/** Product runs keep their own boundary even when the user replies inside their conversation. */
const PRODUCT_CONVERSATION = /^(?:article-publishing|image-research)-/

/**
 * ADR 0060: the one place that decides whether a message the user sent may use the whole machine.
 * Everything downstream consumes the grant and never asks "is this My Space?" again.
 */
export async function issuePersonalSpaceAccess(input: {
  conversationId: string
  workspace: WorkspaceRef
  enabled: () => boolean
  verifiedWorker?: boolean
  automaticProjects?: () => boolean
  personalPath: () => string | null
  protectedRoots: string[]
}): Promise<MachineAccessGrant | undefined> {
  const { conversationId, workspace } = input
  if (
    workspace.kind !== 'local' ||
    isOwnerConversationId(conversationId) ||
    PRODUCT_CONVERSATION.test(conversationId)
  )
    return undefined
  try {
    const personal = input.personalPath()
    const root = await realpath(workspace.path)
    const personalSpace = !!personal && (await realpath(personal)) === root
    if (!personalSpace && !input.verifiedWorker && !ordinaryAgentChat(conversationId))
      return undefined
    const protectedRoots = await Promise.all(
      input.protectedRoots.map((root) => resolveProjectedSymlinkTarget(root)),
    )
    if (personalSpace) return input.enabled() ? { protectedRoots } : undefined
    return input.automaticProjects?.() ? { protectedRoots, automaticProject: true } : undefined
  } catch {
    console.warn('[MachineAccess] 未签发：无法核对“我的空间”目录，按普通项目权限运行')
    return undefined
  }
}

/** Only a verified human takeover can retain an interactive grant on a managed thread. */
export function retainMachineAccess(
  conversationId: string,
  context: AgentSendMessageContext | undefined,
  verifiedWorker = false,
): MachineAccessGrant | undefined {
  if (
    context?.machineAccess?.automaticProject &&
    ((!verifiedWorker && !ordinaryAgentChat(conversationId)) ||
      !context.interactiveLocalMessage ||
      context.automaticRuntime ||
      context.workspaceRef?.kind !== 'local')
  )
    return
  return isOwnerConversationId(conversationId) ||
    context?.ownerExecutionId ||
    context?.ownerSession ||
    context?.articlePublishingPolicy ||
    context?.imageResearchPolicy ||
    context?.allowedTools ||
    context?.disableBuiltinTools
    ? undefined
    : context?.machineAccess
}
