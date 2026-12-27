import { z } from 'zod'
import { browserContextSchema } from './browser-schema'

// Internal to the two Studio preloads. Never carry field contents or selected text.
export const nativeEditChannel = 'studio:native-edit-target'
export const nativeEditSchema = z.union([
  z.literal('cancel'),
  z
    .object({
      sensitive: z.boolean(),
      readOnly: z.boolean(),
      keyboard: z
        .object({
          x: z.number().int().min(0).max(131072),
          y: z.number().int().min(0).max(131072),
          editFlags: browserContextSchema.shape.editFlags,
        })
        .strict()
        .optional(),
    })
    .strict(),
])
export type NativeEditTarget = Exclude<z.infer<typeof nativeEditSchema>, 'cancel'>
