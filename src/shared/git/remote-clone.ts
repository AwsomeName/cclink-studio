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
/** One-time GitHub token. Shared by the IPC contract and the input dialog. */
export const cloneTokenSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[a-zA-Z0-9_-]+$/)

type Repository = {
  kind: 'github-https' | 'https' | 'ssh'
  url: string
  owner: string
  name: string
}

/** Parse before URL normalization so dot segments and embedded credentials never disappear. */
export function parseRemoteCloneRepository(value: string): Repository | null {
  const url = value.trim()
  if (url.length > 512) return null
  const shorthand = /^git@([a-z0-9.-]+):(.+?)\/?$/i.exec(url)
  const address = /^(https:\/\/|ssh:\/\/git@)([a-z0-9.-]+)(?::([0-9]{1,5}))?\/(.+?)\/?$/i.exec(url)
  const host = shorthand?.[1] ?? address?.[2]
  const port = address?.[3]
  const path = shorthand?.[2] ?? address?.[4]
  if (!host || !path) return null
  if (port && (Number(port) < 1 || Number(port) > 65535)) return null
  if (
    host.length > 253 ||
    host.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  )
    return null
  const segments = path.split('/')
  if (
    segments.length < 2 ||
    segments.some((s) => !/^[a-z0-9_.-]+$/i.test(s) || s === '.' || s === '..')
  )
    return null
  const https = address?.[1].toLowerCase() === 'https://'
  if (https && host.toLowerCase() === 'github.com') {
    const repo = parseGitHubHttpsRepository(url)
    return repo ? { ...repo, kind: 'github-https' } : null
  }
  const name = segments.pop()!.replace(/\.git$/i, '')
  if (!name || name === '.' || name === '..') return null
  return { kind: https ? 'https' : 'ssh', url, owner: segments.join('/'), name }
}

const repo = z
  .string()
  .max(512)
  .refine((value) => parseRemoteCloneRepository(value)?.url === value)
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
      url: repo.refine((value) => parseRemoteCloneRepository(value)?.kind === 'github-https'),
      auth: z.literal('temporary'),
      token: cloneTokenSchema,
      /** `requestId` of the clone that was answered with TOKEN_REQUIRED or ACCESS_UNCERTAIN. */
      challengeId: z.string().uuid(),
    })
    .strict(),
  z.object({ ...common, auth: z.literal('remote') }).strict(),
])
export type RemoteCloneInput = z.infer<typeof remoteCloneSchema>
export type RemoteCloneOptions = { enabled: boolean; connected: boolean; reason?: string }
