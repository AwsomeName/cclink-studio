import { z } from 'zod'
import { parseGitHubHttpsRepository } from './project-sync'

// One POSIX directory component. Never pass arbitrary shell fragments or Git options.
export function isCloneFolderName(value: string): boolean {
  return (
    /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_. -]{0,99}$/u.test(value) &&
    !value.endsWith(' ') &&
    !value.endsWith('.') &&
    new TextEncoder().encode(value).length <= 255
  )
}

export const cloneOptionsSchema = z.object({ machineId: z.string().uuid() }).strict()
export const cancelCloneSchema = z.object({ requestId: z.string().uuid() }).strict()
const repo = z
  .string()
  .max(512)
  .refine(
    (value) =>
      /^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9._-]+\/?$/i.test(value) &&
      !!parseGitHubHttpsRepository(value),
  )
const common = {
  ...cloneOptionsSchema.shape,
  ...cancelCloneSchema.shape,
  parent: z.string().min(1).max(4096),
  name: z.string().refine(isCloneFolderName),
  url: repo,
}
export const remoteCloneSchema = z.discriminatedUnion('auth', [
  z
    .object({
      ...common,
      auth: z.literal('temporary'),
      token: z
        .string()
        .min(1)
        .max(512)
        .regex(/^[a-zA-Z0-9_-]+$/),
    })
    .strict(),
  z.object({ ...common, auth: z.enum(['public', 'saved']) }).strict(),
])
export type RemoteCloneInput = z.infer<typeof remoteCloneSchema>
export type RemoteCloneOptions = { enabled: boolean; connected: boolean; reason?: string }
