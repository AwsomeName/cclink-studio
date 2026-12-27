/** FNV-1a：标签和远程主机按同一规则从各自的色板中选色。 */
export function identityColorIndex(key: string, paletteSize: number): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % paletteSize
}
