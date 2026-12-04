import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexHostConnectionStore } from './codexhost-connection-store'
import { parseCodexHostOrigin } from './codexhost-origin'

const roots: string[] = []
const TOKEN = 'a'.repeat(32)

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codexhost-store-'))
  roots.push(root)
  return root
}

describe('parseCodexHostOrigin', () => {
  it('允许回环、局域网、Tailscale 用 http，公网必须 https', () => {
    expect(parseCodexHostOrigin('http://127.0.0.1:4310').kind).toBe('loopback')
    expect(parseCodexHostOrigin('http://192.168.1.20:4310').kind).toBe('lan')
    expect(parseCodexHostOrigin('http://100.101.2.3:4310').kind).toBe('tailscale')
    expect(parseCodexHostOrigin('https://mymac.chost.dev').kind).toBe('https')
    expect(() => parseCodexHostOrigin('http://8.8.8.8:4310')).toThrow(/https/)
    expect(() => parseCodexHostOrigin('http://example.com')).toThrow(/https/)
  })

  it('拒绝带令牌、路径或凭据的登录链接', () => {
    expect(() => parseCodexHostOrigin('http://127.0.0.1:4310/?token=abc')).toThrow()
    expect(() => parseCodexHostOrigin('https://mymac.chost.dev/#token=abc')).toThrow()
    expect(() => parseCodexHostOrigin('https://user:pass@mymac.chost.dev')).toThrow()
    expect(() => parseCodexHostOrigin('ftp://127.0.0.1')).toThrow()
  })
})

describe('CodexHostConnectionStore', () => {
  it('令牌只写入 0600 文件，对外摘要不含令牌', async () => {
    const root = await tempRoot()
    const store = new CodexHostConnectionStore(root)
    const summary = store.add({
      name: '书房 Mac',
      origin: 'http://192.168.1.20:4310/',
      token: TOKEN,
    })

    expect(summary).toMatchObject({
      name: '书房 Mac',
      origin: 'http://192.168.1.20:4310',
      originKind: 'lan',
    })
    expect(JSON.stringify(store.list())).not.toContain(TOKEN)
    expect(store.get(summary.id)?.token).toBe(TOKEN)
    const file = join(root, 'codexhost', 'connections.json')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(join(root, 'codexhost')).mode & 0o777).toBe(0o700)
  })

  it('拒绝重复地址和无效令牌，可以删除', async () => {
    const store = new CodexHostConnectionStore(await tempRoot())
    const summary = store.add({ name: 'A', origin: 'http://127.0.0.1:4310', token: TOKEN })
    expect(() => store.add({ name: 'B', origin: 'http://127.0.0.1:4310', token: TOKEN })).toThrow(
      /添加过/,
    )
    expect(() => store.add({ name: 'C', origin: 'http://127.0.0.1:4311', token: 'short' })).toThrow(
      /令牌/,
    )
    expect(store.remove(summary.id)).toBe(true)
    expect(store.remove(summary.id)).toBe(false)
    expect(store.list()).toEqual([])
  })

  it('可以改名和原地更新令牌，摘要始终不含令牌', async () => {
    const store = new CodexHostConnectionStore(await tempRoot())
    const { id } = store.add({ name: 'A', origin: 'http://127.0.0.1:4310', token: TOKEN })
    expect(store.rename(id, ' 书房 ').name).toBe('书房')
    const newToken = 'b'.repeat(40)
    expect(JSON.stringify(store.updateToken(id, newToken))).not.toContain(newToken)
    expect(store.get(id)).toMatchObject({ name: '书房', token: newToken })
    expect(() => store.updateToken(id, 'bad token with spaces')).toThrow(/令牌/)
    expect(() => store.rename('00000000-0000-4000-8000-000000000000', 'x')).toThrow(/找不到/)
  })

  it('损坏的文件被隔离而不是覆盖', async () => {
    const root = await tempRoot()
    await mkdir(join(root, 'codexhost'), { recursive: true })
    writeFileSync(join(root, 'codexhost', 'connections.json'), '{"broken":', { mode: 0o600 })
    const store = new CodexHostConnectionStore(root)
    expect(store.list()).toEqual([])
    const files = readdirSync(join(root, 'codexhost'))
    expect(files.some((name) => name.startsWith('connections.json.invalid-'))).toBe(true)
    const quarantined = files.find((name) => name.startsWith('connections.json.invalid-'))!
    expect(readFileSync(join(root, 'codexhost', quarantined), 'utf8')).toBe('{"broken":')
  })
})
