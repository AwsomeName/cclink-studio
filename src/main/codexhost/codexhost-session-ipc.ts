import { capabilityBinding } from '../../shared/custom-capability/capability-prompt'
import { codexHostRequestIdSchema } from './codexhost-client'
import { projectSession, scopedSessionId } from './codexhost-session-key'
import { supplementFields } from '../../shared/ipc/agent-schema'
import { z } from 'zod'
import { TERMINAL_SELECTION_LIMIT } from '../../shared/terminal'
import type { BrowserWindow } from 'electron'
import type { CodexHostWorkspaceResult } from '../../shared/codexhost-workspace'
import {
  HARNESS_ID_PATTERN,
  MAX_CODEXHOST_MESSAGE_LENGTH,
  MAX_CODEXHOST_TERMINAL_MOUNTS,
  MAX_PINNED_SESSIONS,
  parseCodexHostModelRef,
} from '../../shared/codexhost-session'
import { bindIpcParser } from '../../shared/ipc/contract'
import { agentImagesSchema } from '../../shared/ipc/image-attachment-schema'
import {
  codexHostWorkspaceIpc,
  codexHostWorkspaceIpcEvents,
} from '../../shared/ipc/codexhost-workspace'
import { codexHostWorkspaceRefSchema } from '../../shared/ipc/workspace-ref-schema'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { CodexHostSessionError, type CodexHostSessionService } from './codexhost-session-service'

const invalid = () => ({
  success: false as const,
  error: { code: 'INVALID_INPUT', message: '参数无效' },
})
const sessionIdSchema = z.string().trim().min(1).max(128)
// Empty text is allowed only together with images; the service enforces that.
const ownedSession = sessionIdSchema.refine(scopedSessionId)
const turnTarget = {
  ref: codexHostWorkspaceRefSchema,
  sessionId: ownedSession,
  epoch: sessionIdSchema,
  turnId: sessionIdSchema,
}
const textSchema = z.string().max(MAX_CODEXHOST_MESSAGE_LENGTH)
const modelRefSchema = z.string().refine((value) => parseCodexHostModelRef(value) !== null)
const imagesSchema = agentImagesSchema.optional()
const terminalSelectionsSchema = z
  .array(
    z
      .string()
      .max(TERMINAL_SELECTION_LIMIT)
      .refine((text) => !!text.trim()),
  )
  .max(MAX_CODEXHOST_TERMINAL_MOUNTS)
  .optional()
const terminalMountsSchema = z
  .array(z.string().uuid())
  .max(MAX_CODEXHOST_TERMINAL_MOUNTS)
  .refine((keys) => new Set(keys).size === keys.length)
  .optional()

/** Conversations of CodexHost remote workspaces (ADR 0045 §3). Never returns tokens. */
export function registerCodexHostSessionIpc(
  getService: () => CodexHostSessionService | null,
  guard: TrustedRendererGuard,
  onUserMessage?: (id: string) => void,
): void {
  async function result<T>(
    action: (service: CodexHostSessionService) => T | Promise<T>,
  ): Promise<CodexHostWorkspaceResult<T>> {
    const service = getService()
    if (!service) {
      return {
        success: false,
        error: { code: 'UNAVAILABLE', message: 'CodexHost 远程功能未能启动' },
      }
    }
    try {
      return { success: true, value: await action(service) }
    } catch (error) {
      const code = error instanceof CodexHostSessionError ? error.code : 'FAILED'
      const message = error instanceof Error ? error.message : '操作失败'
      return {
        success: false,
        error: { code, message, ...(error instanceof CodexHostSessionError ? error.delivery : {}) },
      }
    }
  }
  const one =
    <T extends z.ZodTypeAny>(schema: T) =>
    (args: unknown) =>
      z.tuple([schema]).parse(args) as [z.infer<T>]

  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.listSessions,
      one(
        z
          .object({
            ref: codexHostWorkspaceRefSchema,
            probeHarnesses: z.union([z.boolean(), z.literal('refresh')]).optional(),
            handoffSessionId: ownedSession.optional(),
            more: z.boolean().optional(),
            pinned: z.array(z.string().min(1).max(256)).max(MAX_PINNED_SESSIONS).optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(async (service) => ({
        ...(await service
          .listWorkspace(input.ref, { more: input.more, pinned: input.pinned })
          .then((list) => ({ ...list, sessions: list.sessions.map(projectSession) }))),
        ...(input.probeHarnesses
          ? {
              canHandoff: await service.checkHandoff(input.ref, input.handoffSessionId),
              harnesses: await service.listHarnesses(
                input.ref.endpointId,
                input.probeHarnesses === 'refresh',
              ),
            }
          : {}),
      })),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.watch,
      one(
        z
          .object({
            machineIds: z.array(z.string().uuid()).max(32),
            refs: z.array(codexHostWorkspaceRefSchema).max(128).optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => (service.watch(input.machineIds, input.refs), null)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.setChatEnabled,
      one(z.object({ machineId: z.string().uuid(), enabled: z.boolean() }).strict()),
      invalid,
    ),
    guard,
    (_event, input) =>
      result((service) => (service.setChatEnabled(input.machineId, input.enabled), null)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.startReview,
      one(
        z
          .object({
            machineId: z.string().uuid(),
            text: z.string().trim().min(1).max(16000),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) =>
      result((service) =>
        service.startReview(input).then((result) => ({
          ...result,
          sessionId: service.studioSessionId(input.machineId, result.sessionId),
        })),
      ),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.branchSession,
      one(
        z
          .object({
            sessionId: ownedSession,
            turnId: z
              .string()
              .min(1)
              .max(512)
              .refine((id) => id.trim() === id),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => service.branchSession(input).then(projectSession)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.handoff,
      one(
        z
          .object({
            ...turnTarget,
            completedTurnId: sessionIdSchema,
            target: z.enum(['codex', 'claude-code', 'antigravity']),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result(async (service) => projectSession(await service.handoff(input))),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.handoffHistory,
      one(
        z
          .object({
            sessionId: ownedSession,
            sourceId: ownedSession,
            before: z.int().positive().optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => service.handoffHistory(input)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.reconcileHandoff,
      one(z.object({ sessionId: ownedSession }).strict()),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(async (service) =>
        (await service.reconcileHandoff(input.sessionId)).map(projectSession),
      ),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.createSession,
      one(
        z
          .object({
            ref: codexHostWorkspaceRefSchema,
            capability: capabilityBinding.optional(),
            purpose: z.literal('create-home').optional(),
            harness: z.string().regex(HARNESS_ID_PATTERN),
            model: modelRefSchema.optional(),
            text: textSchema,
            images: imagesSchema,
            terminalMounts: terminalMountsSchema,
            terminalSelections: terminalSelectionsSchema,
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) =>
      result((service) =>
        service
          .createSession(input)
          .then((session) => ({ ...projectSession(session), turnId: session.turnId })),
      ),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.listModels,
      one(
        z
          .object({
            ref: codexHostWorkspaceRefSchema,
            harness: z.string().regex(HARNESS_ID_PATTERN),
            force: z.boolean().optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => service.listModels(input)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.selectModel,
      one(
        z
          .object({
            sessionId: ownedSession,
            ref: codexHostWorkspaceRefSchema,
            model: modelRefSchema,
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => service.selectModel(input)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.resolveDelivery,
      one(z.object({ sessionId: ownedSession, messageId: z.string().uuid() }).strict()),
      invalid,
    ),
    guard,
    (_event, input) =>
      result((service) => {
        service.resolveDelivery(input.sessionId, input.messageId)
        return null
      }),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.sendMessage,
      one(
        z
          .object({
            sessionId: ownedSession,
            text: textSchema,
            images: imagesSchema,
            terminalMounts: terminalMountsSchema,
            terminalSelections: terminalSelectionsSchema,
            allowUnattended: z.boolean().optional(),
            afterStop: z
              .object({ epoch: sessionIdSchema, turnId: sessionIdSchema })
              .strict()
              .optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(async (service) => {
        const receipt = await service.sendMessage(input)
        onUserMessage?.(input.sessionId)
        return receipt
      }),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.readSession,
      one(z.object({ sessionId: sessionIdSchema, recent: z.boolean().optional() }).strict()),
      invalid,
    ),
    guard,
    (_event, input) =>
      result((service) =>
        service
          .readSession(input.sessionId, input.recent !== true)
          .then((view) =>
            scopedSessionId(input.sessionId)
              ? { ...view, session: projectSession(view.session) }
              : view,
          ),
      ),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.updateSession,
      one(
        z
          .object({
            sessionId: ownedSession,
            title: z.string().trim().min(1).max(200).optional(),
            annotation: z.string().trim().max(200).optional(),
            archived: z.boolean().optional(),
            seenTurnId: z.union([z.literal(''), z.string().trim().min(1).max(512)]).optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => projectSession(service.updateSession(input))),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.removeSession,
      one(z.object({ sessionId: ownedSession }).strict()),
      invalid,
    ),
    guard,
    (_event, input) => result((service) => (service.removeSession(input.sessionId), null)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.forgetRemoved,
      one(z.object({ sessionId: ownedSession }).strict()),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(async (service) => (await service.forgetRemoved(input.sessionId), null)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.steer,
      one(
        z
          .object({
            ...turnTarget,
            ...supplementFields,
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) =>
      result(async (service) => {
        const receipt = await service.steer(input)
        if (receipt.status === 'received') onUserMessage?.(input.sessionId)
        return receipt
      }),
  )
  registerTrustedIpcContract(
    bindIpcParser(codexHostWorkspaceIpc.interrupt, one(z.object(turnTarget).strict()), invalid),
    guard,
    (_event, input) => result(async (service) => (await service.interrupt(input), null)),
  )
  registerTrustedIpcContract(
    bindIpcParser(
      codexHostWorkspaceIpc.respond,
      one(
        z
          .object({
            sessionId: ownedSession,
            requestId: codexHostRequestIdSchema,
            actionId: z.string().min(1).max(128),
            epoch: z.string().max(512).optional(),
            questionTurnId: sessionIdSchema.optional(),
            answers: z
              .record(z.string().max(512), z.array(z.string().max(8000)).max(64))
              .refine((v) => Object.keys(v).length <= 32)
              .optional(),
          })
          .strict(),
      ),
      invalid,
    ),
    guard,
    (_event, input) => result(async (service) => (await service.respond(input), null)),
  )
}

export function sendCodexHostSessionChanged(
  getWindow: () => BrowserWindow | null | undefined,
  event: unknown,
): void {
  const window = getWindow()
  if (window && !window.isDestroyed()) {
    window.webContents.send(codexHostWorkspaceIpcEvents.sessionChanged, event)
  }
}
