import { privateDirectoryFiles } from './local-project-files'
import { runInNewContext } from 'node:vm'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PRODUCT_MOCKUP_SCHEME, ProductMockupProtocol } from './product-mockup-protocol'

const createdDirs: string[] = []

afterEach(async () => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeWorkspace(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-mockup-proto-')))
  createdDirs.push(dir)
  await mkdir(join(dir, 'product/_shared/mockup-kit'), { recursive: true })
  await mkdir(join(dir, 'product/1-基础/home/mockups'), { recursive: true })
  await writeFile(
    join(dir, 'product/1-基础/home/mockups/home.html'),
    '<!doctype html><html><body><section data-state="默认">你好</section></body></html>',
  )
  await writeFile(join(dir, 'product/_shared/mockup-kit/frame.css'), 'body { color: #fff; }')
  await writeFile(join(dir, 'secret.txt'), 'outside-product-secret')
  return dir
}

describe('ProductMockupProtocol', () => {
  it('只提供已授权本地工作空间 product/ 内的文件并附带严格 CSP', async () => {
    const ws = await makeWorkspace()
    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(1, await privateDirectoryFiles(ws))
    expect(origin.startsWith(`${PRODUCT_MOCKUP_SCHEME}://`)).toBe(true)

    const htmlRes = await protocol.respond(
      new Request(`${origin}/product/1-%E5%9F%BA%E7%A1%80/home/mockups/home.html`),
    )
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('Content-Type')).toContain('text/html')
    const csp = htmlRes.headers.get('Content-Security-Policy') ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("frame-src 'none'")
    expect(await htmlRes.text()).toContain('data-state="默认"')

    const cssRes = await protocol.respond(
      new Request(`${origin}/product/_shared/mockup-kit/frame.css`),
    )
    expect(cssRes.status).toBe(200)
    expect(cssRes.headers.get('Content-Type')).toContain('text/css')
    expect(cssRes.headers.get('Content-Security-Policy')).toBeNull()
  })

  it('提供同源壳页并拒绝非 product 或非 html 参数', async () => {
    const ws = await makeWorkspace()
    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(1, await privateDirectoryFiles(ws))

    const ok = await protocol.respond(
      new Request(
        `${origin}/__studio_frame__.html?src=${encodeURIComponent('/product/1-基础/home/mockups/home.html')}&state=${encodeURIComponent('默认')}`,
      ),
    )
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Content-Security-Policy')).toContain("frame-src 'self'")
    const body = await ok.text()
    expect(body).toContain('__studioMockup')
    expect(body).not.toContain('frame-src')

    const bad = await protocol.respond(
      new Request(`${origin}/__studio_frame__.html?src=${encodeURIComponent('/secret.txt')}`),
    )
    expect(bad.status).toBe(400)
  })

  it('拒绝路径穿越、符号链接逃逸、非 GET 请求以及已吊销或失效令牌', async () => {
    const ws = await makeWorkspace()
    await symlink(join(ws, 'secret.txt'), join(ws, 'product/escape.html'))

    let active = true
    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(7, await privateDirectoryFiles(ws), () => active)

    expect((await protocol.respond(new Request(`${origin}/product/../secret.txt`))).status).toBe(
      403,
    )
    expect((await protocol.respond(new Request(`${origin}/product/escape.html`))).status).toBe(403)
    expect(
      (
        await protocol.respond(
          new Request(`${origin}/product/_shared/mockup-kit/frame.css`, { method: 'POST' }),
        )
      ).status,
    ).toBe(405)

    // 切工作空间 / 失效回调触发后旧令牌立即作废
    active = false
    expect(
      (await protocol.respond(new Request(`${origin}/product/_shared/mockup-kit/frame.css`)))
        .status,
    ).toBe(404)
  })

  it('拒绝 product 根目录本身为符号链接的工作空间逃逸', async () => {
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'studio-mockup-out-')))
    const ws = await realpath(await mkdtemp(join(tmpdir(), 'studio-mockup-linkroot-')))
    createdDirs.push(outside, ws)
    await writeFile(join(outside, 'leak.html'), '<html>leak</html>')
    await symlink(outside, join(ws, 'product'))

    const protocol = new ProductMockupProtocol()
    const origin = protocol.grant(9, await privateDirectoryFiles(ws))
    expect((await protocol.respond(new Request(`${origin}/product/leak.html`))).status).toBe(403)
  })
})

it('captures trusted inner context menus with bounded visible text only, never relaying arbitrary menu messages', async () => {
  const ws = await makeWorkspace()
  const protocol = new ProductMockupProtocol()
  const origin = protocol.grant(1, await privateDirectoryFiles(ws))
  const body = await (
    await protocol.respond(new Request(origin + '/__studio_frame__.html?src=/product/a.html'))
  ).text()
  const messages: unknown[] = []
  type Listener = (event: object) => void
  const handlers: Record<string, Listener> = {}
  const listen = (type: string, fn: Listener) => {
    handlers[type] = fn
  }
  const inner = {
    contentWindow: {},
    addEventListener: listen,
    contentDocument: { addEventListener: listen },
  }
  runInNewContext(body.match(/<script>([\s\S]*?)<\/script>/)![1], {
    document: { getElementById: () => inner },
    location: { origin },
    window: { addEventListener: listen, parent: { postMessage: (m: unknown) => messages.push(m) } },
  })
  handlers.load({})
  const button = {
    localName: 'button',
    innerText: '开\n关' + 'X'.repeat(80),
    value: 'secret',
    innerHTML: 'secret',
  }
  const event = {
    isTrusted: true,
    preventDefault: () => {},
    clientX: 10,
    clientY: 12,
    target: { closest: (s: string) => (s.includes('button') ? button : null) },
  }
  handlers.contextmenu({ ...event, isTrusted: false })
  expect(messages).toEqual([])
  handlers.contextmenu(event)
  handlers.contextmenu({ ...event, target: { closest: () => button } })
  const point = { __studioMockup: true, type: 'contextmenu', x: 10, y: 12 }
  expect(messages).toEqual([{ ...point, text: '开 关' + 'X'.repeat(57), tag: 'button' }, point])
  handlers.message({ origin, source: inner.contentWindow, data: { ...point, action: 'send' } })
  expect(messages.at(-1)).toEqual({ __studioMockup: true })
})
