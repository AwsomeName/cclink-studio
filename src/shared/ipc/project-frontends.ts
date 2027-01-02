import type { ProjectRef } from '../workspace-ref'
import type { ChangeFile } from './project-change'
import { z } from 'zod'
import { defineIpcCall } from './contract'

export const frontendFile = '.cclink-studio/frontends.json'
export const frontendLimit = 512 * 1024
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const path = z
  .string()
  .max(1024)
  .regex(/\.html?$/i)
  .refine(
    (p) =>
      !/[\\:\p{Cc}]/u.test(p) &&
      p.split('/').every((part) => part && part !== '.' && part !== '..'),
  )
const url = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const u = new URL(value)
      return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password
    } catch {
      return false
    }
  })
  .transform((value) => new URL(value).href)
const html = z.strictObject({ kind: z.literal('html'), path, name: name.optional() })
const site = z.strictObject({ kind: z.literal('url'), url, name })
const entry = z.discriminatedUnion('kind', [html, site])
const id = z.string().uuid()
export const frontendManifest = z
  .strictObject({
    version: z.literal(1),
    entries: z
      .array(z.discriminatedUnion('kind', [html.extend({ id }), site.extend({ id })]))
      .max(500),
  })
  .refine(
    ({ entries }) =>
      new Set(entries.map((e) => e.id)).size === entries.length &&
      new Set(entries.map((e) => (e.kind === 'html' ? e.path : e.url))).size === entries.length,
  )
const revision = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .nullable()
export const frontendInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('scan') }),
  z.strictObject({ action: z.literal('create'), revision, path, template: z.boolean() }),
  z.strictObject({
    action: z.literal('registerHtml'),
    revision,
    paths: z.array(path).min(1).max(500),
  }),
  z.strictObject({ action: z.literal('register'), revision, entry }),
  z.strictObject({ action: z.literal('update'), revision, id, entry }),
  z.strictObject({ action: z.literal('remove'), revision, id }),
])
export type FrontendInput = z.infer<typeof frontendInput>
export type FrontendEntry = z.infer<typeof frontendManifest>['entries'][number]
export type FrontendList = {
  entries: FrontendEntry[]
  revision: string | null
  missing: string[]
  writeReason?: string
}
export type FrontendResult =
  | { error: string }
  | { text: string; plan: { scope: 'frontend'; marker: string; files: ChangeFile[] } }
  | FrontendList
  | { paths: string[]; truncated: boolean }
export const projectFrontendsIpc = {
  request: defineIpcCall<[{ workspaceRef: ProjectRef }, FrontendInput], FrontendResult>(
    'project-frontends:request',
    'workspace-ref',
  ),
}
export interface ProjectFrontendsApi {
  request(ref: ProjectRef, input: FrontendInput): Promise<FrontendResult>
}
