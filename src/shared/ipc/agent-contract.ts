import { promptSuggestionRequest, suggestionRequestId } from '../prompt-suggestion'
import { handoffKinds, handoffKindSchema, localHandoffKindSchema } from '../agent-handoff'
import { MAX_LOCAL_SUPPLEMENT_LENGTH } from '../agent-protocol'
import { localModelRuntimeKeySchema } from '../agent-model'
import { z } from 'zod'
import { categories } from '../mcp-directory'
import type { IpcInvokeDefinition } from './contract'
import { bindIpcParser, bindNoArgsIpc, ipcArgs } from './contract'
import { absolutePathSchema, boundedIdentifierSchema } from './input-schema'
import { agentOpenSessionResponseSchema } from './agent-session-open'
import {
  agentIpc,
  agentMcpIpc,
  type AgentCommandResult,
  type AgentSendMessageArgs,
  type AgentSendMessageInput,
  type AgentSetScopeArgs,
  type ExternalMcpServerInput,
} from './agent'
import {
  sessionViewResponseSchema,
  sessionListResponseSchema,
  supplementFields,
  agentCompactPayloadSchema,
  agentConversationConfigurationSchema,
  agentConfirmationIdSchema,
  agentConversationIdSchema,
  interruptedIdsSchema,
  agentImagesSchema,
  agentPermissionModeSchema,
  agentRoleDraftSchema,
  agentRoleRefSchema,
  agentScopeSchema,
  agentRuntimeBindingSchema,
  agentSkillRefsSchema,
  agentSendMessageInputSchema,
  agentToolModuleIdSchema,
  mcpServerNameSchema,
  mcpServerSchema,
  mcpServerUpdatesSchema,
  nullableAgentSessionIdSchema,
  nullableAgentSessionCompatibilityFingerprintSchema,
  optionalAgentConversationIdSchema,
} from './agent-schema'
import { workspaceRefSchema } from './workspace-ref-schema'

function requireArgs(args: unknown[], count: number, channel: string): void {
  if (args.length !== count) throw new Error(`IPC ${channel} 需要 ${count} 个参数`)
}

function bindOptionalConversation<Result>(
  definition: IpcInvokeDefinition<[conversationId?: string], Result>,
) {
  return bindIpcParser(definition, (args) => {
    if (args.length > 1) throw new Error(`IPC ${definition.channel} 最多接受 1 个参数`)
    return ipcArgs(optionalAgentConversationIdSchema.parse(args[0]))
  })
}

function bindConversation<Result>(
  definition: IpcInvokeDefinition<[conversationId: string], Result>,
) {
  return bindIpcParser(definition, (args) => {
    requireArgs(args, 1, definition.channel)
    return ipcArgs(agentConversationIdSchema.parse(args[0]))
  })
}

function mapCommandParseError(error: unknown): AgentCommandResult {
  return { success: false, error: error instanceof Error ? error.message : String(error) }
}

export const agentIpcContracts = {
  branchConversation: bindIpcParser(agentIpc.branchConversation, (args) => {
    requireArgs(args, 2, agentIpc.branchConversation.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      z
        .object({
          workspaceRef: workspaceRefSchema,
          runId: boundedIdentifierSchema(),
          sessionId: boundedIdentifierSchema(),
          fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict()
        .parse(args[1]),
    )
  }),
  handoff: bindIpcParser(agentIpc.handoff, (args) => {
    requireArgs(args, 2, agentIpc.handoff.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      z
        .object({
          from: localHandoffKindSchema,
          targets: z.array(handoffKindSchema).min(1).max(handoffKinds.length),
          workspaceRef: workspaceRefSchema.optional(),
          quotaRunId: boundedIdentifierSchema().optional(),
          api: z
            .object({
              provider: z.string().min(1).max(100),
              apiBaseUrl: z.string().max(2048),
              modelName: z.string().max(512),
            })
            .strict()
            .optional(),
        })
        .strict()
        .parse(args[1]),
    )
  }),
  saveMessageImages: bindIpcParser(agentIpc.saveMessageImages, (args) => {
    requireArgs(args, 2, agentIpc.saveMessageImages.channel)
    return ipcArgs(agentConversationIdSchema.parse(args[0]), agentImagesSchema.parse(args[1]))
  }),
  readMessageImage: bindIpcParser(agentIpc.readMessageImage, (args) => {
    requireArgs(args, 2, agentIpc.readMessageImage.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      z
        .string()
        .regex(/^[a-f0-9]{64}\.(png|jpg|gif|webp)$/)
        .parse(args[1]),
    )
  }),
  getInterruptedDelegations: bindConversation(agentIpc.getInterruptedDelegations),
  dismissInterruptedDelegations: bindIpcParser(agentIpc.dismissInterruptedDelegations, (args) => {
    requireArgs(args, 2, agentIpc.dismissInterruptedDelegations.channel)
    return ipcArgs(agentConversationIdSchema.parse(args[0]), interruptedIdsSchema.parse(args[1]))
  }),
  sendMessage: bindIpcParser(
    agentIpc.sendMessage,
    (args): AgentSendMessageArgs => {
      if (args.length === 1) {
        return [agentSendMessageInputSchema.parse(args[0]) as AgentSendMessageInput]
      }
      if (args.length === 2) {
        return [
          agentConversationIdSchema.parse(args[0]),
          agentSendMessageInputSchema.parse(args[1]) as AgentSendMessageInput,
        ]
      }
      throw new Error(`IPC ${agentIpc.sendMessage.channel} 需要 1 或 2 个参数`)
    },
    (error) => Promise.reject(error),
  ),
  abort: bindIpcParser(agentIpc.abort, (args) => {
    requireArgs(args, 2, agentIpc.abort.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      boundedIdentifierSchema().parse(args[1]),
    )
  }),
  supplement: bindIpcParser(agentIpc.supplement, (args) => {
    requireArgs(args, 2, agentIpc.supplement.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      z
        .object({
          runId: boundedIdentifierSchema(),
          ...supplementFields,
          content: z.string().trim().min(1).max(MAX_LOCAL_SUPPLEMENT_LENGTH),
        })
        .strict()
        .parse(args[1]),
    )
  }),
  getStatus: bindOptionalConversation(agentIpc.getStatus),
  getRunStatus: bindIpcParser(agentIpc.getRunStatus, (args) => {
    requireArgs(args, 2, agentIpc.getRunStatus.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      boundedIdentifierSchema().parse(args[1]),
    )
  }),
  getContextUsage: bindOptionalConversation(agentIpc.getContextUsage),
  compactConversation: bindIpcParser(agentIpc.compactConversation, (args) => {
    requireArgs(args, 2, agentIpc.compactConversation.channel)
    return ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      agentCompactPayloadSchema.parse(args[1]),
    )
  }),
  setScope: bindIpcParser(agentIpc.setScope, (args): AgentSetScopeArgs => {
    if (args.length === 1) return [agentScopeSchema.parse(args[0])]
    if (args.length === 2) {
      return [agentConversationIdSchema.parse(args[0]), agentScopeSchema.parse(args[1])]
    }
    throw new Error(`IPC ${agentIpc.setScope.channel} 需要 1 或 2 个参数`)
  }),
  getScope: bindOptionalConversation(agentIpc.getScope),
  resetSession: bindOptionalConversation(agentIpc.resetSession),
  restoreConversation: bindIpcParser(agentIpc.restoreConversation, (args) => {
    if (args.length < 3 || args.length > 7) {
      throw new Error(`IPC ${agentIpc.restoreConversation.channel} 需要 3 至 7 个参数`)
    }
    const parsed = ipcArgs(
      agentConversationIdSchema.parse(args[0]),
      nullableAgentSessionIdSchema.parse(args[1]),
      agentConversationConfigurationSchema.parse(args[2]),
      args.length >= 4
        ? nullableAgentSessionCompatibilityFingerprintSchema.parse(args[3])
        : undefined,
      args.length >= 5 ? agentSkillRefsSchema.parse(args[4]) : undefined,
      args.length >= 6 ? agentRuntimeBindingSchema.parse(args[5]) : undefined,
    )
    return args.length === 7
      ? ipcArgs(...parsed, workspaceRefSchema.optional().parse(args[6]))
      : parsed
  }),
  listRoles: bindNoArgsIpc(agentIpc.listRoles),
  createRole: bindIpcParser(agentIpc.createRole, (args) => {
    requireArgs(args, 1, agentIpc.createRole.channel)
    return ipcArgs(agentRoleDraftSchema.parse(args[0]))
  }),
  updateRole: bindIpcParser(agentIpc.updateRole, (args) => {
    requireArgs(args, 3, agentIpc.updateRole.channel)
    return ipcArgs(
      boundedIdentifierSchema().parse(args[0]),
      z.number().int().positive().max(1_000_000).parse(args[1]),
      agentRoleDraftSchema.parse(args[2]),
    )
  }),
  copyRole: bindIpcParser(agentIpc.copyRole, (args) => {
    requireArgs(args, 1, agentIpc.copyRole.channel)
    return ipcArgs(agentRoleRefSchema.parse(args[0]))
  }),
  setRoleArchived: bindIpcParser(agentIpc.setRoleArchived, (args) => {
    requireArgs(args, 2, agentIpc.setRoleArchived.channel)
    return ipcArgs(boundedIdentifierSchema().parse(args[0]), z.boolean().parse(args[1]))
  }),
  exportRole: bindIpcParser(agentIpc.exportRole, (args) => {
    requireArgs(args, 2, agentIpc.exportRole.channel)
    return ipcArgs(agentRoleRefSchema.parse(args[0]), absolutePathSchema.parse(args[1]))
  }),
  previewImportRole: bindIpcParser(agentIpc.previewImportRole, (args) => {
    requireArgs(args, 1, agentIpc.previewImportRole.channel)
    return ipcArgs(absolutePathSchema.parse(args[0]))
  }),
  commitImportRole: bindIpcParser(agentIpc.commitImportRole, (args) => {
    requireArgs(args, 2, agentIpc.commitImportRole.channel)
    return ipcArgs(
      boundedIdentifierSchema().parse(args[0]),
      z.enum(['update', 'copy']).parse(args[1]),
    )
  }),
  installSkill: bindIpcParser(agentIpc.installSkill, (args) => {
    requireArgs(args, 1, agentIpc.installSkill.channel)
    return ipcArgs(
      z
        .string()
        .max(64)
        .regex(/^[a-z][a-z0-9-]*$/)
        .parse(args[0]),
    )
  }),
  listSkills: bindNoArgsIpc(agentIpc.listSkills),
  listCommands: bindOptionalConversation(agentIpc.listCommands),
  listModels: bindIpcParser(agentIpc.listModels, (args) => {
    if (args.length < 1 || args.length > 2) {
      throw new Error(`IPC ${agentIpc.listModels.channel} 需要 1 或 2 个参数`)
    }
    return ipcArgs(
      localModelRuntimeKeySchema.parse(args[0]),
      z.object({ force: z.boolean().optional() }).strict().optional().parse(args[1]),
    )
  }),
  closeConversation: bindConversation(agentIpc.closeConversation),
  getCapabilities: bindNoArgsIpc(agentIpc.getCapabilities),
  requestPromptSuggestion: bindIpcParser(agentIpc.requestPromptSuggestion, (args) => {
    requireArgs(args, 1, agentIpc.requestPromptSuggestion.channel)
    return ipcArgs(promptSuggestionRequest.parse(args[0]))
  }),
  cancelPromptSuggestion: bindIpcParser(agentIpc.cancelPromptSuggestion, (args) => {
    requireArgs(args, 1, agentIpc.cancelPromptSuggestion.channel)
    return ipcArgs(suggestionRequestId.parse(args[0]))
  }),
  probeRuntime: bindNoArgsIpc(agentIpc.probeRuntime),
  listToolModules: bindNoArgsIpc(agentIpc.listToolModules),
  setToolModuleEnabled: bindIpcParser(agentIpc.setToolModuleEnabled, (args) => {
    requireArgs(args, 2, agentIpc.setToolModuleEnabled.channel)
    return ipcArgs(agentToolModuleIdSchema.parse(args[0]), z.boolean().parse(args[1]))
  }),
  resolveToolConfirmation: bindIpcParser(agentIpc.resolveToolConfirmation, (args) => {
    if (args.length < 2 || args.length > 3) {
      throw new Error(`IPC ${agentIpc.resolveToolConfirmation.channel} 需要 2 或 3 个参数`)
    }
    return ipcArgs(
      agentConfirmationIdSchema.parse(args[0]),
      z.boolean().parse(args[1]),
      z.boolean().optional().parse(args[2]),
    )
  }),
  resolveSessionView: bindIpcParser(agentIpc.resolveSessionView, (args) => {
    requireArgs(args, 1, agentIpc.resolveSessionView.channel)
    return ipcArgs(sessionViewResponseSchema.parse(args[0]))
  }),
  resolveSessionList: bindIpcParser(agentIpc.resolveSessionList, (args) => {
    requireArgs(args, 1, agentIpc.resolveSessionList.channel)
    return ipcArgs(sessionListResponseSchema.parse(args[0]))
  }),
  resolveOpenSession: bindIpcParser(agentIpc.resolveOpenSession, (args) => {
    requireArgs(args, 1, agentIpc.resolveOpenSession.channel)
    return ipcArgs(agentOpenSessionResponseSchema.parse(args[0]))
  }),
  listReviews: bindNoArgsIpc(agentIpc.listReviews),
  getPermissionMode: bindNoArgsIpc(agentIpc.getPermissionMode),
  setPermissionMode: bindIpcParser(agentIpc.setPermissionMode, (args) => {
    requireArgs(args, 1, agentIpc.setPermissionMode.channel)
    return ipcArgs(agentPermissionModeSchema.parse(args[0]))
  }),
} as const

const onlineTerm = z
  .string()
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
  .trim()
  .min(1)
const directoryQuery = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('local'),
      query: z.string().max(256),
      category: z.enum(categories).optional(),
      offset: z.number().int().min(0).max(400000),
    })
    .strict(),
  z.object({ kind: z.literal('refresh') }).strict(),
  z
    .object({
      kind: z.enum(['github', 'registry']),
      query: onlineTerm,
      cursor: z
        .string()
        .min(1)
        .max(2048)
        .regex(/^[^\p{Cc}\p{Cf}]+$/u)
        .optional(),
    })
    .strict(),
  z.object({ kind: z.literal('skills'), query: onlineTerm }).strict(),
])

export const agentMcpIpcContracts = {
  directory: bindIpcParser(agentMcpIpc.directory, (args) => {
    requireArgs(args, 1, agentMcpIpc.directory.channel)
    return ipcArgs(directoryQuery.parse(args[0]))
  }),
  listServers: bindNoArgsIpc(agentMcpIpc.listServers),
  addServer: bindIpcParser(
    agentMcpIpc.addServer,
    (args) => {
      requireArgs(args, 1, agentMcpIpc.addServer.channel)
      return ipcArgs(mcpServerSchema.parse(args[0]) as ExternalMcpServerInput)
    },
    mapCommandParseError,
  ),
  removeServer: bindIpcParser(agentMcpIpc.removeServer, (args) => {
    requireArgs(args, 1, agentMcpIpc.removeServer.channel)
    return ipcArgs(mcpServerNameSchema.parse(args[0]))
  }),
  updateServer: bindIpcParser(agentMcpIpc.updateServer, (args) => {
    requireArgs(args, 2, agentMcpIpc.updateServer.channel)
    return ipcArgs(
      mcpServerNameSchema.parse(args[0]),
      mcpServerUpdatesSchema.parse(args[1]) as Partial<ExternalMcpServerInput>,
    )
  }),
  copyServer: bindIpcParser(agentMcpIpc.copyServer, (args) => {
    requireArgs(args, 2, agentMcpIpc.copyServer.channel)
    return ipcArgs(mcpServerNameSchema.parse(args[0]), mcpServerNameSchema.parse(args[1]))
  }),
  reloadConfig: bindNoArgsIpc(agentMcpIpc.reloadConfig),
} as const
