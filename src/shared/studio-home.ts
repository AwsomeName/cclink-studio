import { z } from 'zod'

export const studioHomeFile = 'STUDIO_HOME.md'
export const studioHomeRules = 'STUDIO_HOME.rules.md'
export const studioHomeLimit = 128 * 1024

export const homeFileRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({ action: z.literal('draft'), id: z.string().uuid() }).strict(),
  z
    .object({
      action: z.literal('create'),
      text: z
        .string()
        .max(studioHomeLimit)
        .refine((s) => !!s.trim() && !s.includes('\0')),
    })
    .strict(),
  z
    .object({ action: z.literal('locate'), relative: z.string().max(1024).refine(validHomePath) })
    .strict(),
])
export type HomeFileRequest = z.infer<typeof homeFileRequest>
export type HomeFileResult =
  | { status: 'missing' }
  | { status: 'read' | 'draft'; text: string; evidence?: string[]; rules?: string | null }
  | { status: 'file' | 'directory' }

export function validHomePath(value: string) {
  return (
    !/[\\:?#%\u0000-\u001f\u007f]/.test(value) &&
    value
      .split('/')
      .every(
        (part) =>
          part !== '' &&
          part !== '.' &&
          part !== '..' &&
          part !== '.git' &&
          part !== '.cclink-studio',
      )
  )
}
