import { z } from 'zod'

export const CAPABILITY_LIMITS = {
  capabilities: 100,
  files: 200,
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 10 * 1024 * 1024,
  manifestBytes: 64 * 1024,
  instructionsBytes: 32 * 1024,
  stateBytes: 64 * 1024,
  dataFileBytes: 2 * 1024 * 1024,
  dataListEntries: 500,
  snapshots: 20,
} as const

export const capabilityId = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/)

export const dataRule = z
  .object({
    /** 项目相对路径。只允许精确文件，或「目录/*.扩展名」一层通配。 */
    path: z.string().min(1).max(512).refine(isCapabilityDataPattern),
    access: z.enum(['read', 'readwrite']),
    label: z.string().trim().min(1).max(80).optional(),
    /** 默认左栏列出哪些文件。 */
    list: z.boolean().default(false),
  })
  .strict()

export const capabilityManifest = z
  .object({
    schemaVersion: z.literal(1),
    id: capabilityId,
    name: z.string().trim().min(1).max(40),
    description: z.string().trim().max(500).default(''),
    hasSidebar: z.boolean().default(false),
    data: z.array(dataRule).max(20).default([]),
    createdAt: z.string().datetime(),
  })
  .strict()

export const capabilityIdentity = (id: string) => `custom-html:${id}` as const

export type CapabilityManifest = z.infer<typeof capabilityManifest>
export type DataRule = z.infer<typeof dataRule>

export function isCapabilityDataPath(path: string): boolean {
  return path.length <= 512 && path.split('/').every(isSegment)
}

function isSegment(value: string) {
  return (
    !!value &&
    !value.startsWith('.') &&
    !/[. ]$/.test(value) &&
    !/[\\:*?"<>|]/.test(value) &&
    !Array.from(value).some((c) => c.charCodeAt(0) < 32) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)
  )
}

export function isCapabilityDataPattern(path: string) {
  const parts = path.split('/')
  const leaf = parts.pop()!
  return (
    path.length <= 512 &&
    parts.every(isSegment) &&
    (isSegment(leaf) || (parts.length > 0 && /^\*\.[a-z0-9]+$/i.test(leaf)))
  )
}

export function matchesDataRule(pattern: string, path: string) {
  if (!isCapabilityDataPath(path)) return false
  const index = pattern.indexOf('*')
  return index === -1
    ? path === pattern
    : path.startsWith(pattern.slice(0, index)) &&
        path.lastIndexOf('/') === index - 1 &&
        path.endsWith(pattern.slice(index + 1))
}

export const resourceTypes = new Map(
  Object.entries({
    html: 'text/html',
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    json: 'application/json',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    woff2: 'font/woff2',
    md: 'text/markdown',
    txt: 'text/plain',
  }),
)

export function capabilityMime(path: string) {
  const dot = path.lastIndexOf('.')
  return dot > path.lastIndexOf('/') && isCapabilityDataPath(path)
    ? resourceTypes.get(path.slice(dot + 1).toLowerCase())
    : undefined
}

export function definitionFileLimit(path: string) {
  return path === 'capability.json'
    ? CAPABILITY_LIMITS.manifestBytes
    : path === 'instructions.md'
      ? CAPABILITY_LIMITS.instructionsBytes
      : CAPABILITY_LIMITS.fileBytes
}
