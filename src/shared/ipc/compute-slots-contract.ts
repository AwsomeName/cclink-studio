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
const tokenSchema = z.string().trim().min(16).max(512).regex(/^\S+$/)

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
  addCodexHost: bind(
    computeSlotsIpc.addCodexHost,
    z.tuple([
      z
        .object({ name: nameSchema, origin: z.string().trim().min(1).max(512), token: tokenSchema })
        .strict(),
    ]),
  ),
  renameNode: bind(
    computeSlotsIpc.renameNode,
    z.tuple([z.object({ nodeId: nodeIdSchema, name: nameSchema }).strict()]),
  ),
  updateNodeToken: bind(
    computeSlotsIpc.updateNodeToken,
    z.tuple([z.object({ nodeId: nodeIdSchema, token: tokenSchema }).strict()]),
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
