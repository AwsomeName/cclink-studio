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
const connectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('paste'), text: z.string().max(8192) }).strict(),
  z
    .object({
      kind: z.literal('manual'),
      origin: z.string().max(512),
      token: z.string().max(512),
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

export const computeSlotsContracts = {
  getBoard: bind(computeSlotsIpc.getBoard, z.tuple([])),
  refresh: bind(computeSlotsIpc.refresh, z.tuple([refreshSchema])),
  cancel: bind(computeSlotsIpc.cancel, z.tuple([optionalNodeSchema])),
  previewCodexHostInput: bind(
    computeSlotsIpc.previewCodexHostInput,
    z.tuple([z.object({ connection: connectionSchema }).strict()]),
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
  discoverLocalCodexHost: bind(computeSlotsIpc.discoverLocalCodexHost, z.tuple([])),
  importLocalCodexHost: bind(
    computeSlotsIpc.importLocalCodexHost,
    z.tuple([z.object({ origin: loopbackOriginSchema }).strict()]),
  ),
} as const
