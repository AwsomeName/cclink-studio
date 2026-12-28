import { collectMarkdownDestinations } from '../../shared/markdown-document'
interface ImageReference {
  destination: string
  start: number
  end: number
  alt: string
}

export function collectImageReferences(markdown: string): ImageReference[] {
  const references: ImageReference[] = collectMarkdownDestinations(markdown)
    // The HTML pass below records the whole tag and its alt, including width-adjusted images.
    .filter((destination) => destination.image && !destination.sizedImage)
    .map((destination) => ({
      destination: destination.value,
      start: destination.start,
      end: destination.end,
      alt: extractInlineAlt(markdown, destination.start),
    }))
  const definitions = new Map<string, string>()
  for (const match of markdown.matchAll(
    /^ {0,3}\[([^\n\x5d]+)\]:\s*(?:<([^>\n]+)>|([^\s\n]+))/gimu,
  )) {
    definitions.set(match[1].trim().toLowerCase(), match[2] ?? match[3] ?? '')
  }
  for (const match of markdown.matchAll(/!\[([^\n\x5d]*)\]\[([^\n\x5d]+)\]/gu)) {
    const destination = definitions.get(match[2].trim().toLowerCase())
    if (!destination) continue
    references.push({
      destination,
      start: match.index,
      end: match.index + match[0].length,
      alt: match[1],
    })
  }
  for (const match of markdown.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/giu)) {
    const alt = /\balt\s*=\s*["']([^"']*)["']/iu.exec(match[0])?.[1] ?? ''
    references.push({
      destination: match[1],
      start: match.index,
      end: match.index + match[0].length,
      alt,
    })
  }
  return references.sort((left, right) => left.start - right.start)
}

function extractInlineAlt(markdown: string, destinationStart: number): string {
  const prefix = markdown.slice(Math.max(0, destinationStart - 1_000), destinationStart)
  return /!\[([^\n\x5d]*)\]\(\s*(?:<)?[^\n]*$/u.exec(prefix)?.[1] ?? ''
}
