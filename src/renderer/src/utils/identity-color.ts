/** FNV-1a：标签和远程主机按同一规则从各自的色板中选色。 */
export function identityColorIndex(
  key: string,
  paletteSize: number,
  mode: 'mixed' | 'legacy' = 'mixed',
): number {
  if (!Number.isSafeInteger(paletteSize) || paletteSize <= 0) return 0
  let hash = 0x811c9dc5
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  // 8 色取模只使用最低三位。混入高位，同时保留既有标签配色。
  if (mode === 'mixed') {
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
    hash ^= hash >>> 16
  }
  return (hash >>> 0) % paletteSize
}
