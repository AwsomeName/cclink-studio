import type { WebContents, WebContentsView } from 'electron'

const NIGHT_MODE_WORLD_ID = 10_140
const RECHECK_MS = 650

// Electron 43.10.1 resolves removeInsertedCSS for user sheets but leaves them
// installed. Keep only inert filter values there. Remove the consuming sheet
// (author origin) to restore even sites with their own filters, without reload.
// Rotate hues after inversion to preserve status colors. Media compensates
// for the page contrast (1 / 0.84), subject to sRGB clipping.
const NIGHT_CSS = `
  html {
    --cclink-night-page: invert(0.92) hue-rotate(180deg) !important;
    --cclink-night-media: invert(1) hue-rotate(180deg) contrast(1.19) !important;
  }
`

// Don't override html/body backgrounds. Rechecks must still see the site's own theme.
// A picture renders its img, and an iframe composites the whole child document once.
const APPLY_CSS = `
  html:root { filter: var(--cclink-night-page) !important; }
  iframe { background-color: #ffffff !important; }
  :is(img, video, canvas, iframe, svg image, input[type="image"]):not(:is(video, canvas, iframe) *) {
    filter: var(--cclink-night-media) !important;
  }
`

interface PageColors {
  samples: number[]
  hasFilters: boolean
}

export function isLightPage({ samples }: PageColors): boolean {
  return samples.filter((value) => value >= 128).length > samples.length / 2
}

// Serialized into the isolated world. Only send 49 luminance values back to main.
function probePage(): PageColors | null {
  const { documentElement: html, body } = document
  if (
    !['text/html', 'application/xhtml+xml'].includes(document.contentType) ||
    !html ||
    !body ||
    body.firstElementChild?.matches('embed[type="application/pdf"]')
  )
    return null

  // Premultiplied luma allows top-down composition to stop at the first opaque layer.
  type Layer = { luma: number; alpha: number }
  // Computed values keep oklch(), lab(), color() etc. as authored. Let Chromium
  // convert them to sRGB bytes instead of mistaking modern light themes for black.
  let context: OffscreenCanvasRenderingContext2D | null | undefined
  const convert = (css: string): number[] | undefined => {
    context ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
    if (!context) return undefined
    context.fillStyle = '#000'
    context.fillStyle = css
    context.clearRect(0, 0, 1, 1)
    context.fillRect(0, 0, 1, 1)
    const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data
    return [r, g, b, alpha / 255]
  }
  const color = (css: string): Layer => {
    if (css === 'transparent') return { luma: 0, alpha: 0 }
    const channels = css.startsWith('rgb') ? css.match(/[\d.]+/g)?.map(Number) : convert(css)
    if (!channels || channels.length < 3) return { luma: 0, alpha: 1 }
    const [r, g, b, alpha = 1] = channels
    return { luma: (0.2126 * r + 0.7152 * g + 0.0722 * b) * alpha, alpha }
  }
  const cache = new Map<Element, Layer>()
  const background = (element: Element): Layer => {
    const cached = cache.get(element)
    if (cached) return cached
    const style = getComputedStyle(element)
    let layer = color(style.backgroundColor)
    const image = style.backgroundImage
    if (image && image !== 'none') {
      // Approximate gradients by their computed stops. Unknown images cannot
      // establish a light vote, even if the fallback color is white.
      const stops =
        image.includes('gradient(') && !image.includes('url(')
          ? image.match(/(?:rgba?|oklch|oklab|lch|lab|color)\([^()]+\)/g)?.map(color)
          : null
      if (stops?.length) {
        const alpha = stops.reduce((sum, stop) => sum + stop.alpha, 0) / stops.length
        const luma = stops.reduce((sum, stop) => sum + stop.luma, 0) / stops.length
        layer = { luma: luma + layer.luma * (1 - alpha), alpha: alpha + layer.alpha * (1 - alpha) }
      } else layer = { luma: 0, alpha: 1 }
    }
    const opacity = Number(style.opacity || 1)
    layer.luma *= opacity
    layer.alpha *= opacity
    // A translucent modal backdrop dims the page without changing its theme.
    if (style.position === 'fixed' && layer.alpha < 1) {
      const r = element.getBoundingClientRect()
      // Allow fractional edges at non-default zoom and space reserved for scrollbars.
      if (
        r.left <= 1 &&
        r.top <= 1 &&
        r.right >= innerWidth * 0.9 &&
        r.bottom >= innerHeight * 0.9
      ) {
        layer = { luma: 0, alpha: 0 }
      }
    }
    cache.set(element, layer)
    return layer
  }

  const root = getComputedStyle(html)
  const schemes = root.colorScheme.split(/\s+/)
  const dark =
    schemes.includes('dark') &&
    (!schemes.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches)
  // With transparent html the body background propagates to the entire canvas,
  // including points outside the body's box. Never composite that layer twice.
  const canvas = background(html).alpha === 0 ? body : html
  const base = background(canvas)
  const backdrop = base.luma + (1 - base.alpha) * (dark ? 0 : 255)
  const samples: number[] = []
  for (let row = 0; row < 7; row++) {
    for (let column = 0; column < 7; column++) {
      const x = ((column + 0.5) * innerWidth) / 7
      const y = ((row + 0.5) * innerHeight) / 7
      let remaining = 1
      let value = 0
      for (const element of document.elementsFromPoint(x, y)) {
        if (element === html || element === canvas) continue
        const layer = background(element)
        value += layer.luma * remaining
        remaining *= 1 - layer.alpha
        if (!remaining) break
      }
      samples.push(value + remaining * backdrop)
    }
  }
  return { samples, hasFilters: !!root.getPropertyValue('--cclink-night-page') }
}

const PROBE = `(${probePage.toString()})()`
const STOP = 'globalThis.__cclinkNightModeStop?.()'
const WATCH = `new Promise(resolve => {
  ${STOP}
  const media = matchMedia('(prefers-color-scheme: dark)')
  let timer
  const finish = changed => {
    clearTimeout(timer)
    observer.disconnect()
    media.removeEventListener('change', notify)
    window.removeEventListener('pagehide', stop)
    delete globalThis.__cclinkNightModeStop
    resolve(changed)
  }
  const stop = () => finish(false)
  const notify = () => {
    clearTimeout(timer)
    timer = setTimeout(() => finish(true), 150)
  }
  const observer = new MutationObserver(notify)
  for (const node of new Set([document.documentElement, document.body,
    document.getElementById('root'), document.getElementById('app'), document.body?.firstElementChild])) {
    if (node) observer.observe(node, { attributes: true, childList: true })
  }
  media.addEventListener('change', notify)
  window.addEventListener('pagehide', stop)
  globalThis.__cclinkNightModeStop = stop
})`

function isWebPage(url: string): boolean {
  return /^https?:\/\//i.test(url) && !/\.pdf$/i.test(url.split(/[?#]/, 1)[0])
}

/** Per-view rendering resources only. SettingsService owns the user's preference. */
export class BrowserNightMode {
  private readonly wc: WebContents
  private generation = 0
  private key?: string
  private filtersKey?: string
  private timer?: ReturnType<typeof setTimeout>
  private watching = false
  private disposed = false
  private enabled = false

  constructor(private readonly view: WebContentsView) {
    this.wc = view.webContents
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed || this.wc.isDestroyed() || this.enabled === enabled) return
    this.enabled = enabled
    this.sync()
  }

  sync(newDocument = false): void {
    if (this.disposed || this.wc.isDestroyed()) return
    const generation = ++this.generation
    clearTimeout(this.timer)
    this.stopWatching()
    const shouldCheck = this.enabled && isWebPage(this.wc.getURL())
    if (newDocument || !shouldCheck) this.clearStyle()
    if (!shouldCheck) return

    void this.check(generation)
    // One bounded follow-up for hydration and in-progress theme transitions.
    this.timer = setTimeout(() => {
      if (generation !== this.generation) return
      this.stopWatching()
      void this.check(++this.generation)
    }, RECHECK_MS)
  }

  private stopWatching(): void {
    if (!this.watching || this.wc.isDestroyed()) return
    this.watching = false
    void this.wc
      .executeJavaScriptInIsolatedWorld(NIGHT_MODE_WORLD_ID, [{ code: STOP }])
      .catch(() => undefined)
  }

  private async watch(generation: number): Promise<void> {
    this.watching = true
    try {
      const changed = await this.wc.executeJavaScriptInIsolatedWorld(NIGHT_MODE_WORLD_ID, [
        { code: WATCH },
      ])
      if (generation !== this.generation || this.wc.isDestroyed()) return
      this.watching = false
      if (changed === true) this.sync()
    } catch {
      // Navigation can destroy the isolated world while the promise is pending.
      if (generation === this.generation) this.watching = false
    }
  }

  private async check(generation: number): Promise<void> {
    if (this.wc.isDestroyed()) return
    try {
      const colors: PageColors | null = await this.wc.executeJavaScriptInIsolatedWorld(
        NIGHT_MODE_WORLD_ID,
        [{ code: PROBE }],
      )
      if (generation !== this.generation || this.wc.isDestroyed()) return
      if (colors) void this.watch(generation)
      if (!colors || !isLightPage(colors)) {
        this.clearStyle()
        return
      }
      if (this.key) return
      if (!colors.hasFilters && !this.filtersKey) {
        const filters = await this.wc.insertCSS(NIGHT_CSS, { cssOrigin: 'user' })
        if (generation !== this.generation || this.wc.isDestroyed()) {
          this.remove(filters)
          return
        }
        this.filtersKey = filters
      }
      const key = await this.wc.insertCSS(APPLY_CSS, { cssOrigin: 'author' })
      if (this.wc.isDestroyed()) return
      if (generation !== this.generation) this.remove(key)
      else {
        this.key = key
        this.view.setBackgroundColor('#141414')
      }
    } catch {
      if (generation === this.generation) this.clearStyle()
    }
  }

  private remove(key: string): void {
    if (!this.wc.isDestroyed()) void this.wc.removeInsertedCSS(key).catch(() => undefined)
  }

  private clearStyle(): void {
    if (!this.wc.isDestroyed()) this.view.setBackgroundColor('#ffffff')
    if (this.key) this.remove(this.key)
    if (this.filtersKey) this.remove(this.filtersKey)
    this.key = undefined
    this.filtersKey = undefined
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.generation++
    clearTimeout(this.timer)
    this.stopWatching()
    this.clearStyle()
  }
}
