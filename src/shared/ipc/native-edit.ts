import { z } from 'zod'
import { browserContextSchema } from './browser-schema'

// Internal to the two Studio preloads. Never carry field contents or selected text.
export const nativeEditIpcEvents = { target: 'studio:native-edit-target' } as const
export const nativeEditSchema = z.union([
  z.literal('cancel'),
  z
    .object({
      sensitive: z.boolean(),
      readOnly: z.boolean(),
      credentialMouse: browserContextSchema.shape.editFlags.optional(),
      keyboard: z
        .object({
          x: z.number().int().min(0).max(131072),
          y: z.number().int().min(0).max(131072),
          editFlags: browserContextSchema.shape.editFlags,
        })
        .strict()
        .optional(),
    })
    .strict()
    .refine((target) => !target.credentialMouse || (target.sensitive && !target.keyboard)),
])
export type NativeEditTarget = Exclude<z.infer<typeof nativeEditSchema>, 'cancel'>
