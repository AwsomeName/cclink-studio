import { randomBytes } from 'node:crypto'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'

export const PRODUCT_MOCKUP_SCHEME = 'studio-product-mockup'

const MAX_ASSET_BYTES = 16 * 1024 * 1024
const SHELL_ROUTE = '/__studio_frame__.html'

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

const MOCKUP_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
  "frame-src 'none'",
  "script-src 'unsafe-inline' 'self'",
  "style-src 'unsafe-inline' 'self'",
  "img-src data: blob: 'self'",
  "font-src data: 'self'",
].join('; ')

const SHELL_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
  "frame-src 'self'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
].join('; ')

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

interface GrantRecord {
  token: string
  ownerId: number
  workspacePath: string
  isValid?: () => boolean
}

function buildShellHtml(srcPath: string, initialState: string | null): string {
  const targetUrl = initialState ? `${srcPath}?state=${encodeURIComponent(initialState)}` : srcPath
  const safeUrl = JSON.stringify(targetUrl)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
html, body, iframe { margin: 0; padding: 0; width: 100%; height: 100%; border: 0; overflow: hidden; background: transparent; }
</style>
</head>
<body>
<iframe id="inner" sandbox="allow-scripts allow-same-origin"></iframe>
<script>
(function () {
  var inner = document.getElementById('inner');
  var origin = location.origin;
  var pending = [];
  var ready = false;
  inner.addEventListener('load', function () {
    // Listen in the loaded document. Never forward a command, HTML, form value or URL.
    var doc = inner.contentDocument;
    if (doc) doc.addEventListener('contextmenu', function (event) {
      event.preventDefault();
      if (!event.isTrusted) return;
      var hit = event.target;
      var menu = { __studioMockup: true, type: 'contextmenu', x: event.clientX, y: event.clientY };
      if (hit && hit.closest && !hit.closest('input, textarea, select, [contenteditable]')) {
        var control = hit.closest('button, a, label, [role="button"], [role="switch"], [role="checkbox"], [role="tab"]');
        var element = control || hit;
        var tag = element.localName;
        if (/^[a-z][a-z0-9-]{0,23}$/.test(tag) && tag !== 'body' && tag !== 'html') {
          var text = (element.innerText || '').replace(/[\\s\\u0000-\\u001f\\u007f-\\u009f]+/g, ' ').trim();
          if (control || (!element.childElementCount && text && text.length <= 60)) {
            menu.tag = tag;
            if (text) menu.text = text.slice(0, 60);
          }
        }
      }
      window.parent.postMessage(menu, '*');
    }, true);
    ready = true;
    while (pending.length) {
      var msg = pending.shift();
      inner.contentWindow && inner.contentWindow.postMessage(msg, origin);
    }
  });
  inner.src = ${safeUrl};
  window.addEventListener('message', function (e) {
    if (!e.data || typeof e.data !== 'object') return;
    if (e.source === window.parent) {
      var out = {};
      if (typeof e.data.showState === 'string') out.showState = e.data.showState;
      if (typeof e.data.reflectState === 'string') out.reflectState = e.data.reflectState;
      if (typeof e.data.pulse === 'string' || e.data.pulse === null) out.pulse = e.data.pulse;
      if (Object.keys(out).length === 0) return;
      if (ready && inner.contentWindow) inner.contentWindow.postMessage(out, origin);
      else pending.push(out);
      return;
    }
    if (e.source === inner.contentWindow && e.origin === origin) {
      var relay = { __studioMockup: true };
      if (Array.isArray(e.data.states)) relay.states = e.data.states.filter(function (s) { return typeof s === 'string'; });
      if (typeof e.data.state === 'string') relay.state = e.data.state;
      if (typeof e.data.width === 'number' && isFinite(e.data.width)) relay.width = e.data.width;
      if (typeof e.data.height === 'number' && isFinite(e.data.height)) relay.height = e.data.height;
      if (typeof e.data.stepId === 'string') relay.stepId = e.data.stepId;
      if (Array.isArray(e.data.happen)) relay.happen = e.data.happen;
      if (Array.isArray(e.data.look)) relay.look = e.data.look;
      window.parent.postMessage(relay, '*');
    }
  });
})();
</script>
</body>
</html>`
}

function validateProductPathname(pathname: string): string[] | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (!decoded.startsWith('/product/') || decoded.includes('\\') || decoded.includes('\0')) {
    return null
  }
  const parts = decoded.slice(1).split('/')
  if (parts.length < 2 || parts[0] !== 'product') return null
  if (parts.some((part) => !part || part === '.' || part === '..')) return null
  return parts
}

export class ProductMockupProtocol {
  private readonly byToken = new Map<string, GrantRecord>()
  private readonly byOwner = new Map<number, GrantRecord>()

  /** 为当前本地工作空间签发或复用只读效果图协议源。工作空间变更或窗口失效时自动吊销。 */
  grant(ownerId: number, workspacePath: string, isValid?: () => boolean): string {
    const existing = this.byOwner.get(ownerId)
    if (existing && existing.workspacePath === workspacePath) {
      existing.isValid = isValid
      return `${PRODUCT_MOCKUP_SCHEME}://${existing.token}`
    }
    this.revoke(ownerId)
    const token = randomBytes(16).toString('hex')
    const record: GrantRecord = { token, ownerId, workspacePath, isValid }
    this.byOwner.set(ownerId, record)
    this.byToken.set(token, record)
    return `${PRODUCT_MOCKUP_SCHEME}://${token}`
  }

  revoke(ownerId: number): void {
    const existing = this.byOwner.get(ownerId)
    if (!existing) return
    this.byOwner.delete(ownerId)
    this.byToken.delete(existing.token)
  }

  reset(): void {
    this.byOwner.clear()
    this.byToken.clear()
  }

  async respond(request: Request): Promise<Response> {
    if (request.method !== 'GET') {
      return new Response(null, { status: 405, headers: BASE_HEADERS })
    }
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response(null, { status: 400, headers: BASE_HEADERS })
    }
    if (url.protocol !== `${PRODUCT_MOCKUP_SCHEME}:`) {
      return new Response(null, { status: 403, headers: BASE_HEADERS })
    }
    const grant = this.byToken.get(url.hostname)
    if (!grant) {
      return new Response(null, { status: 404, headers: BASE_HEADERS })
    }
    if (grant.isValid && !grant.isValid()) {
      this.revoke(grant.ownerId)
      return new Response(null, { status: 404, headers: BASE_HEADERS })
    }

    if (url.pathname === SHELL_ROUTE) {
      const src = url.searchParams.get('src') ?? ''
      const parts = validateProductPathname(src)
      if (!parts || !/\.(?:html|htm)$/i.test(parts[parts.length - 1])) {
        return new Response(null, { status: 400, headers: BASE_HEADERS })
      }
      const normalizedSrc = '/' + parts.map((p) => encodeURIComponent(p)).join('/')
      const state = url.searchParams.get('state')
      return new Response(buildShellHtml(normalizedSrc, state), {
        status: 200,
        headers: {
          ...BASE_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': SHELL_CSP,
        },
      })
    }

    const parts = validateProductPathname(url.pathname)
    if (!parts) {
      return new Response(null, { status: 403, headers: BASE_HEADERS })
    }

    let workspaceReal: string
    let productRootReal: string
    let targetReal: string
    try {
      const productPath = join(grant.workspacePath, 'product')
      const productLinkInfo = await lstat(productPath)
      if (productLinkInfo.isSymbolicLink() || !productLinkInfo.isDirectory()) {
        return new Response(null, { status: 403, headers: BASE_HEADERS })
      }
      workspaceReal = await realpath(grant.workspacePath)
      productRootReal = await realpath(productPath)
      if (productRootReal !== join(workspaceReal, 'product')) {
        return new Response(null, { status: 403, headers: BASE_HEADERS })
      }
      targetReal = await realpath(join(grant.workspacePath, ...parts))
    } catch {
      return new Response(null, { status: 404, headers: BASE_HEADERS })
    }
    if (targetReal !== productRootReal && !targetReal.startsWith(productRootReal + sep)) {
      return new Response(null, { status: 403, headers: BASE_HEADERS })
    }

    try {
      const info = await stat(targetReal)
      if (!info.isFile() || info.size > MAX_ASSET_BYTES) {
        return new Response(null, { status: 404, headers: BASE_HEADERS })
      }
      const bytes = await readFile(targetReal)
      const ext = extname(targetReal).toLowerCase()
      const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream'
      const headers: Record<string, string> = {
        ...BASE_HEADERS,
        'Content-Type': contentType,
      }
      if (ext === '.html' || ext === '.htm' || ext === '.svg') {
        headers['Content-Security-Policy'] = MOCKUP_CSP
      }
      return new Response(new Uint8Array(bytes), { status: 200, headers })
    } catch {
      return new Response(null, { status: 404, headers: BASE_HEADERS })
    }
  }
}

export const productMockupProtocol = new ProductMockupProtocol()
