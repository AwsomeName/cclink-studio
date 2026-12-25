export function parseRasterDataUrl(
  value: string | undefined,
): { dataUrl: string; mimeType: string; base64: string } | null {
  const match = value?.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/)
  return match ? { dataUrl: match[0], mimeType: match[1], base64: match[2] } : null
}

export function safeHttpsImageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}
