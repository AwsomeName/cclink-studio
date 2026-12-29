import { z } from 'zod'
import { bindIpcParser, type IpcInvokeDefinition } from './contract'
import { computeSlotsIpc } from './compute-slots'
import type { ComputeSlotResult } from '../compute-slots'

const nodeIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z]+(:[A-Za-z0-9._-]+)?$/)
const optionalNodeSchema = z.object({ nodeId: nodeIdSchema.optional() }).strict()
const refreshSchema = z
  .object({
    nodeId: nodeIdSchema.optional(),
    scope: z.enum(['all', 'this-machine']).optional(),
  })
  .strict()
const loopbackOriginSchema = z
  .string()
  .max(64)
  .regex(/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/)
const nameSchema = z.string().trim().min(1).max(64)
/** Shape only; the main process does the real parsing and reports problems as a preview. */
const connectionSchema = z.object({ draftId: z.string().uuid() }).strict()
const previewConnectionSchema = z.union([
  z
    .object({
      draftId: z.string().uuid(),
      text: z.string().max(8192),
      origin: z.string().max(2048).optional(),
      edit: z
        .object({
          previousId: z.string().uuid(),
          start: z.number().int().min(0).max(8192),
          end: z.number().int().min(0).max(8192),
        })
        .strict()
        .optional(),
    })
    .strict(),
  z
    .object({
      draftId: z.string().uuid(),
      origin: z.string().max(2048),
      token: z.string().max(8192),
    })
    .strict(),
  z
    .object({
      draftId: z.string().uuid(),
      origin: z.string().max(2048),
      tokenDraftId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      draftId: z.string().uuid(),
      origin: z.string().max(2048).optional(),
    })
    .strict(),
])
function bind<Args extends unknown[], Value>(
  definition: IpcInvokeDefinition<Args, ComputeSlotResult<Value>>,
  schema: z.ZodType<Args>,
) {
  return bindIpcParser(
    definition,
    (args) => schema.parse(args),
    () => ({
      success: false as const,
      error: { code: 'INVALID_INPUT', message: '算力位参数无效，请检查输入后重试。' },
    }),
  )
}

const routeNode = z.object({ nodeId: z.string().regex(/^codexhost:[a-f0-9-]{36}$/i) }).strict()
export const computeSlotsContracts = {
  editRoutes: bind(
    computeSlotsIpc.editRoutes,
    z.tuple([
      z.discriminatedUnion('action', [
        routeNode.extend({
          action: z.literal('add'),
          addresses: z.array(z.string().trim().min(1).max(512)).min(1).max(16),
        }),
        routeNode.extend({ action: z.literal('link'), draftId: z.string().uuid() }),
        routeNode.extend({ action: z.literal('check') }),
        routeNode.extend({
          action: z.enum(['remove', 'trust']),
          addressId: z.union([z.literal('primary'), z.string().uuid()]),
        }),
      ]),
    ]),
  ),
  getBoard: bind(computeSlotsIpc.getBoard, z.tuple([])),
  refresh: bind(computeSlotsIpc.refresh, z.tuple([refreshSchema])),
  cancel: bind(computeSlotsIpc.cancel, z.tuple([optionalNodeSchema])),
  previewCodexHostInput: bind(
    computeSlotsIpc.previewCodexHostInput,
    z.tuple([z.object({ connection: previewConnectionSchema }).strict()]),
  ),
  verifyCodexHostInput: bind(
    computeSlotsIpc.verifyCodexHostInput,
    z.tuple([z.object({ connection: connectionSchema }).strict()]),
  ),
  clearCodexHostDraft: bind(
    computeSlotsIpc.clearCodexHostDraft,
    z.tuple([connectionSchema.partial()]),
  ),
  addCodexHost: bind(
    computeSlotsIpc.addCodexHost,
    z.tuple([
      z
        .object({
          connection: connectionSchema,
          name: z.string().trim().max(64).optional(),
        })
        .strict(),
    ]),
  ),
  renameNode: bind(
    computeSlotsIpc.renameNode,
    z.tuple([z.object({ nodeId: nodeIdSchema, name: nameSchema }).strict()]),
  ),
  updateCodexHostConnection: bind(
    computeSlotsIpc.updateCodexHostConnection,
    z.tuple([z.object({ nodeId: nodeIdSchema, connection: connectionSchema }).strict()]),
  ),
  removeNode: bind(
    computeSlotsIpc.removeNode,
    z.tuple([z.object({ nodeId: nodeIdSchema }).strict()]),
  ),
  loginStartup: bind(
    computeSlotsIpc.loginStartup,
    z.tuple([
      z.union([
        z
          .object({ target: z.enum(['studio', 'codexhost']), action: z.literal('inspect') })
          .strict(),
        z
          .object({
            target: z.enum(['studio', 'codexhost']),
            action: z.enum(['enable', 'disable']),
            confirmed: z.literal(true),
            routes: z.enum(['none', 'lan', 'relay', 'both', 'blocked']),
          })
          .strict(),
      ]),
    ]),
  ),
  localAccess: bind(
    computeSlotsIpc.localAccess,
    z.tuple([
      z.union([
        z.object({ action: z.enum(['inspect', 'refresh']) }).strict(),
        z
          .object({
            action: z.literal('enable'),
            route: z.literal('relay'),
            restore: z.literal('lan').optional(),
          })
          .strict(),
        z
          .object({
            action: z.literal('enable'),
            route: z.literal('lan'),
            restartConfirmed: z.literal(true),
            restore: z.literal('relay').optional(),
          })
          .strict(),
        z
          .object({
            action: z.enum(['copy', 'qr']),
            route: z.enum(['relay', 'lan']),
            origin: z.string().max(256),
          })
          .strict(),
      ]),
    ]),
  ),
  localDesktop: bind(computeSlotsIpc.localDesktop, z.tuple([z.enum(['inspect', 'open'])])),
  discoverLocalCodexHost: bind(computeSlotsIpc.discoverLocalCodexHost, z.tuple([])),
  importLocalCodexHost: bind(
    computeSlotsIpc.importLocalCodexHost,
    z.tuple([z.object({ origin: loopbackOriginSchema }).strict()]),
  ),
} as const
