import { createHash } from 'node:crypto'
import {
  MAX_AGENT_IMAGES,
  MAX_AGENT_IMAGE_EDGE,
  MAX_STORED_AGENT_IMAGE_BYTES,
} from '../../shared/agent-image-limits'
import { readImageHeader } from '../../shared/image-header'
import { record } from './codexhost-client'

interface Receipt {
  clientId: string
  assets: (string | null)[]
}

/** The Host owns the transcript. Keep only bounded, in-memory raster previews (ADR 0045). */
export class CodexHostMessageImages {
  private readonly images = new Map<string, string>()
  private readonly receipts = new Map<string, Receipt>()
  private bytes = 0

  constructor(private readonly budget = 48 * 1024 * 1024) {}

  read(scope: string, assetId: string) {
    const key = scope + '/' + assetId
    const url = this.images.get(key)
    // Least recently used goes first: submitted bytes of a path-only echo cannot be fetched again.
    if (url !== undefined) {
      this.images.delete(key)
      this.images.set(key, url)
    }
    return url
  }

  forget(scope: string) {
    for (const key of this.images.keys()) if (key.startsWith(scope + '/')) this.drop(key)
    for (const key of this.receipts.keys())
      if (key.startsWith(scope + '/')) this.receipts.delete(key)
  }

  clear() {
    this.images.clear()
    this.receipts.clear()
    this.bytes = 0
  }

  // Some harnesses replace sent data with a localImage path outside the workspace.
  // Never read that path. Only the original user message may use the submitted bytes.
  submitted(scope: string, clientId: string, images: { url: string }[]) {
    return { clientId, assets: images.map(({ url }) => this.put(scope, url)) }
  }

  confirm(scope: string, turnId: string, receipt: Receipt) {
    this.receipts.set(scope + '/' + turnId, receipt)
    if (this.receipts.size > 256) this.receipts.delete(this.receipts.keys().next().value!)
  }

  project(scope: string, turnId: string, clientId: unknown, first: boolean, parts: unknown[]) {
    const receipt = first ? this.receipts.get(scope + '/' + turnId) : undefined
    const sent =
      receipt &&
      (clientId == null || clientId === receipt.clientId) &&
      receipt.assets.length === parts.length
        ? receipt.assets
        : undefined
    return parts.slice(0, MAX_AGENT_IMAGES).map((part, index) => {
      const image = record(part)
      const inline = image.type === 'image' && this.put(scope, image.url)
      if (inline) return inline
      const asset = sent?.[index]
      return asset && this.read(scope, asset) ? asset : null
    })
  }

  private drop(key: string) {
    this.bytes -= this.images.get(key)!.length
    this.images.delete(key)
  }

  private put(scope: string, url: unknown): string | null {
    if (
      typeof url !== 'string' ||
      url.length > 4 * Math.ceil(MAX_STORED_AGENT_IMAGE_BYTES / 3) + 32
    )
      return null
    const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
    if (!match || match[2].length % 4 !== 0) return null
    const asset =
      createHash('sha256').update(url).digest('hex') +
      '.' +
      (match[1] === 'jpeg' ? 'jpg' : match[1])
    const key = scope + '/' + asset
    if (this.images.has(key)) this.drop(key)
    else {
      try {
        const bytes = Buffer.from(match[2], 'base64')
        if (bytes.length > MAX_STORED_AGENT_IMAGE_BYTES) return null
        const header = readImageHeader(bytes)
        if (
          header.mediaType !== 'image/' + match[1] ||
          Math.max(header.width, header.height) > MAX_AGENT_IMAGE_EDGE
        )
          return null
      } catch {
        return null
      }
    }
    this.images.set(key, url)
    this.bytes += url.length
    while (this.bytes > this.budget || this.images.size > 512)
      this.drop(this.images.keys().next().value!)
    return asset
  }
}
