import { z } from 'zod'
import { fsPathSchema } from './fs-schema'

const uuid = z.string().min(1).max(128)
const coordinate = z.number().finite().min(-100_000).max(100_000)

export const schematicEditOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('set_field'),
      uuid,
      field: z.string().min(1).max(64),
      value: z.string().max(4096),
    })
    .strict(),
  z
    .object({
      op: z.literal('move'),
      uuids: z.array(uuid).min(1).max(500),
      dx: coordinate,
      dy: coordinate,
    })
    .strict(),
  z.object({ op: z.literal('rotate'), uuid }).strict(),
  z.object({ op: z.literal('mirror'), uuid, axis: z.enum(['x', 'y']) }).strict(),
  z.object({ op: z.literal('delete'), uuids: z.array(uuid).min(1).max(500) }).strict(),
  z
    .object({
      op: z.literal('set_attributes'),
      uuid,
      dnp: z.boolean().optional(),
      inBom: z.boolean().optional(),
      onBoard: z.boolean().optional(),
    })
    .strict(),
])

export const schematicEditRequestSchema = z
  .object({
    path: fsPathSchema,
    revision: z.number().int().min(0),
    ops: z.array(schematicEditOpSchema).min(1).max(200),
  })
  .strict()

export const schematicReviewActionSchema = z.enum(['accept', 'revert'])
