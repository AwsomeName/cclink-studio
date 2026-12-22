import { z } from 'zod'

const catalog = z.object({
  version: z.literal(1),
  nodes: z
    .array(
      z.object({
        url: z.string().max(512),
        tier: z.string(),
        healthy: z.boolean().optional(),
      }),
    )
    .max(128),
})

export function officialRelay(relay: string) {
  return /^https:\/\/(?:ws|[a-z0-9-]+\.n)\.chost\.dev$/.test(relay)
}

// Resolve only after the specified official node failed, never on app startup.
// No identity, credential, pin or request metadata goes to the catalog.
export async function otherOfficialNodes(current: string, signal: AbortSignal) {
  if (!officialRelay(current)) return []
  const response = await fetch('https://app.chost.dev/v2/nodes.json', {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
  })
  const reader = response.body?.getReader()
  if (!reader) return []
  try {
    if (!response.ok) return []
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 65536) return []
      chunks.push(part.value)
    }
    const { nodes } = catalog.parse(JSON.parse(Buffer.concat(chunks).toString()))
    const candidates = nodes.filter(
      (n) => n.tier === 'official' && n.healthy !== false && officialRelay(n.url),
    )
    return [...new Set(candidates.map((n) => n.url))].filter((url) => url !== current).slice(0, 3)
  } finally {
    await reader.cancel().catch(() => {})
  }
}
