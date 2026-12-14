import { z } from 'zod'
import { fsPathSchema } from './fs-schema'

const uuid = z.string().min(1).max(128)
const coordinate = z.number().finite().min(-100_000).max(100_000)
const point = z.object({ x: coordinate, y: coordinate }).strict()
const angle = z.number().finite().min(-360).max(360)
export const libIdSchema = z
  .string()
  .min(3)
  .max(256)
  .regex(/^[^:\n"]+:[^\n"]+$/u, 'libId 应为“库:符号”')

export const kicadEditOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('place_symbol'),
      libId: libIdSchema,
      at: point,
      angle: angle.optional(),
      mirror: z.enum(['x', 'y']).nullable().optional(),
      unit: z.number().int().min(1).max(256).optional(),
      reference: z.string().max(64).optional(),
      value: z.string().max(4096).optional(),
      footprint: z.string().max(4096).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_wire'),
      kind: z.enum(['wire', 'bus']).optional(),
      points: z.array(point).min(2).max(200),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_label'),
      text: z.string().min(1).max(200),
      at: point,
      angle: angle.optional(),
      kind: z.enum(['label', 'global_label', 'hierarchical_label']).optional(),
    })
    .strict(),
  z.object({ op: z.literal('add_bus_entry'), at: point, size: point }).strict(),
  z.object({ op: z.literal('add_no_connect'), at: point }).strict(),
  z
    .object({
      op: z.literal('move_footprint'),
      uuids: z.array(uuid).min(1).max(500),
      dx: coordinate,
      dy: coordinate,
      detach: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('rotate_footprint'),
      uuid,
      degrees: z.number().finite().min(-360).max(360).optional(),
    })
    .strict(),
  z.object({ op: z.literal('flip_footprint'), uuid }).strict(),
  z
    .object({
      op: z.literal('reshape_copper'),
      tracks: z.array(z.object({ uuid, points: z.array(point).min(2).max(500) }).strict()).max(500),
      vias: z.array(z.object({ uuid, at: point }).strict()).max(128),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_route'),
      net: z.string().max(512),
      width: z.number().finite().positive().max(20),
      runs: z
        .array(
          z
            .object({ layer: z.string().min(1).max(64), points: z.array(point).min(2).max(500) })
            .strict(),
        )
        .max(50),
      vias: z
        .array(
          z
            .object({
              at: point,
              size: z.number().finite().positive().max(20),
              drill: z.number().finite().positive().max(20),
            })
            .strict(),
        )
        .max(50),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_zone'),
      net: z.string().max(512),
      layer: z.string().min(1).max(64),
      outline: z.array(point).min(3).max(2000),
      clearance: z.number().finite().positive().max(10).optional(),
      minThickness: z.number().finite().positive().max(10).optional(),
      keepout: z
        .object({
          tracks: z.boolean(),
          vias: z.boolean(),
          pads: z.boolean(),
          copperpour: z.boolean(),
          footprints: z.boolean(),
        })
        .strict()
        .optional(),
      layers: z.array(z.string().min(1).max(64)).min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('add_board_shape'),
      shape: z.enum(['rect', 'circle', 'polygon', 'arc']),
      points: z.array(point).min(2).max(2000),
      layer: z.string().min(1).max(64).optional(),
      width: z.number().finite().positive().max(10).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('set_shape_points'),
      uuid,
      points: z.array(point).min(2).max(2000),
    })
    .strict(),
  z
    .object({
      op: z.literal('set_footprint_field'),
      uuid,
      field: z.string().min(1).max(64),
      value: z.string().max(4096),
    })
    .strict(),
  z.object({ op: z.literal('delete_board_items'), uuids: z.array(uuid).min(1).max(500) }).strict(),
  z
    .object({
      op: z.literal('add_board_outline'),
      x: coordinate,
      y: coordinate,
      width: z.number().finite().positive().max(2000),
      height: z.number().finite().positive().max(2000),
    })
    .strict(),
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
  z
    .object({
      op: z.literal('drag'),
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

export const sheetContext = z
  .object({ root: fsPathSchema, instance: z.string().min(1).max(8192) })
  .strict()
const sheetFrame = z
  .object({
    kind: z.enum(['create', 'reference']),
    file: z.string().min(1).max(1024),
    name: z.string().trim().min(1).max(200),
    at: point,
    size: point,
  })
  .strict()
export const hierarchyEditSchema = sheetContext
  .extend({
    path: fsPathSchema,
    revision: z.number().int().min(0),
    action: z.union([
      sheetFrame,
      z.object({ kind: z.literal('import'), uuid }).strict(),
      z.object({ kind: z.literal('annotate') }).strict(),
    ]),
  })
  .strict()

export const kicadEditRequestSchema = z
  .object({
    path: fsPathSchema,
    revision: z.number().int().min(0),
    sheet: sheetContext.optional(),
    ops: z.array(kicadEditOpSchema).min(1).max(200),
    patch: z.boolean().optional(),
  })
  .strict()

export const kicadReviewActionSchema = z.enum(['accept', 'revert'])

export const autorouteOptions = z
  .object({
    scope: z.enum(['all', 'nets', 'footprints']),
    selection: z.array(z.string().min(1).max(2048)).max(4096),
    layers: z.array(z.string().min(1).max(64)).min(1).max(64),
    keep: z.boolean(),
  })
  .strict()
