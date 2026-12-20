import {
  collectMarkdownDestinations,
  isExternalMarkdownDestination,
  splitMarkdownDestinationSuffix,
  markdownAssetDirectoryName,
} from './markdown-document'

// Lexical paths only. These helpers never grant access to the resolved file.
function parseRootAndSegments(rawPath: string): { root: string; segments: string[] } | null {
  const normalized = rawPath.replace(/\\/g, '/')
  let root = ''
  let rest = normalized
  const driveMatch = /^([a-z]:)\/(.*)$/i.exec(normalized)
  if (driveMatch) {
    root = `${driveMatch[1].toLowerCase()}/`
    rest = driveMatch[2]
  } else if (normalized.startsWith('/')) {
    root = '/'
    rest = normalized.slice(1)
  } else {
    return null
  }

  const segments: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      segments.pop()
    } else {
      segments.push(part)
    }
  }
  return { root, segments }
}

export function normalizeDirectoryPath(filePath: string): string | null {
  const parsed = parseRootAndSegments(filePath)
  if (!parsed) return null
  parsed.segments.pop()
  return `${parsed.root}${parsed.segments.join('/')}`
}

export function resolvePosixPath(baseDir: string, relativeTarget: string): string | null {
  const parsed = parseRootAndSegments(baseDir)
  if (!parsed) return null
  const segments = [...parsed.segments]
  for (const part of relativeTarget.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      segments.pop()
    } else {
      segments.push(part)
    }
  }
  return `${parsed.root}${segments.join('/')}`
}

export function relativePosixPath(fromDir: string, toPath: string): string | null {
  const fromParsed = parseRootAndSegments(fromDir)
  const toParsed = parseRootAndSegments(toPath)
  if (!fromParsed || !toParsed || fromParsed.root !== toParsed.root) return null

  let common = 0
  while (
    common < fromParsed.segments.length &&
    common < toParsed.segments.length &&
    fromParsed.segments[common] === toParsed.segments[common]
  ) {
    common += 1
  }

  const upCount = fromParsed.segments.length - common
  const parts: string[] = []
  for (let i = 0; i < upCount; i += 1) parts.push('..')
  for (let i = common; i < toParsed.segments.length; i += 1) {
    parts.push(toParsed.segments[i])
  }
  return parts.join('/')
}

/** Used for both on-disk documents and unsaved editor buffers before trashing a resource group. */
export function usesMarkdownResources(
  documentPath: string,
  source: string,
  resources: string[],
): boolean {
  const dir = normalizeDirectoryPath(documentPath)
  if (!dir) return false
  // Treat case and Unicode variants conservatively on case-insensitive volumes.
  const key = (path: string) => path.replace(/\\/g, '/').normalize('NFC').toLowerCase()
  const roots = resources.map(key)
  const inside = (path: string) => {
    const candidate = key(path)
    return roots.some((root) => candidate === root || candidate.startsWith(root + '/'))
  }
  // Two extensions of the same basename share the resource directory and manifest.
  if (inside(resolvePosixPath(dir, markdownAssetDirectoryName(documentPath))!)) return true
  return collectMarkdownDestinations(source).some(({ value }) => {
    if (isExternalMarkdownDestination(value) && !/^(?:file:|[a-z]:[\\/])/i.test(value)) return false
    const { path } = splitMarkdownDestinationSuffix(value)
    let decoded = path
    try {
      decoded = decodeURIComponent(path)
    } catch {
      /* literal percent in a local path */
    }
    decoded = decoded
      .replace(/\\/g, '/')
      .replace(/^file:\/\/\//i, '/')
      .replace(/^\/([a-z]:\/)/i, '$1')
    const absolute = decoded.startsWith('/') || /^[a-z]:\//i.test(decoded)
    const target = absolute ? resolvePosixPath(decoded, '') : resolvePosixPath(dir, decoded)
    return !!target && inside(target)
  })
}
