import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserLoginTrace } from './browser-login-trace'
import { BrowserSessionDiagnostics } from './browser-session-diagnostics'

let dir: string
let file: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'login-trace-'))
  file = join(dir, 'trace.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})
const binding = { accountId: 'private-account', profileId: 'private-profile' }
const entryUrl = 'https://register.example.org/private-path?token=private-value'
function fixture() {
  const get = vi.fn(async ({ url }: { url: string }) =>
    url === entryUrl
      ? [
          { name: 'session', session: true, value: 'private-session' },
          { name: 'private-name', session: false, value: 'private-cookie' },
        ]
      : [],
  )
  const flushStore = vi.fn()
  const execute = vi.fn().mockResolvedValue([3, 2])
  const wc = {
    getURL: () => 'https://private-name:private-pass@www.example.org/private-url#private-hash',
    id: 5,
    isDestroyed: () => false,
    session: { isPersistent: () => true, cookies: { get, flushStore } },
    executeJavaScriptInIsolatedWorld: execute,
  } as unknown as WebContents
  const trace = new BrowserLoginTrace(
    { file, resolve: ({ accountId }) => (accountId ? { ...binding, entryUrl } : null) },
    new BrowserSessionDiagnostics(),
  )
  return { wc, trace, get, execute, flushStore }
}

it('compares saved and visible origins and retains only bounded metadata after restart', async () => {
  const { trace, wc, flushStore } = fixture()
  trace.record(wc, binding, '绑定账号')
  trace.record(wc, binding, '页内导航')
  trace.record(wc, binding, '请求被拒', undefined, 401, 'https://api.example.org/private-api')
  trace.record(wc, binding, '关闭页面')
  await trace.flush()
  const stored = await readFile(file, 'utf8')
  const report = (
    await fixture().trace.report([{ wc, binding: { ...binding, profileId: 'different' } }])
  ).join('\n')
  expect(report).toContain('此前运行最近 4 条')
  expect(report).toMatch(/导出时.*匹配=false/)
  expect(report).toMatch(
    /绑定账号.*匹配=true.*入口=https:\/\/register.example.org 页面=https:\/\/www.example.org/,
  )
  expect(report).toContain('HTTP=401 请求源=https://api.example.org')
  expect(report).toContain('页面 Cookie 0/0')
  expect(report).toContain('入口 Cookie 1/1 疑似登录=0/1')
  expect(report).toContain('localStorage=3 sessionStorage=2')
  expect(stored + report).not.toContain('private-')
  expect(flushStore).not.toHaveBeenCalled()
})

it('never probes ordinary views and distinguishes blocked reads and invalid history from empty data', async () => {
  await writeFile(file, '[{"page":"private-payload"}]')
  const { trace, wc, get, execute } = fixture()
  trace.record(wc, { accountId: null, profileId: null }, '加载完成')
  await trace.flush()
  expect(get).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  get.mockRejectedValue(Error('private-error'))
  execute.mockRejectedValue(Error('private-script'))
  const report = (await trace.report([{ wc, binding }])).join('\n')
  expect(report).toContain('部分记录采集或读写失败')
  expect(report).toContain('页面 Cookie 读取失败')
  expect(report).toContain('localStorage=未知 sessionStorage=未知')
  expect(report).not.toContain('private-')
})

it('caps saved samples and does not run page scripts during close or navigation start', async () => {
  const { wc, trace, execute } = fixture()
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 20; j++) trace.record(wc, binding, j % 2 ? '导航开始' : '关闭页面')
    await trace.flush()
  }
  expect(execute).not.toHaveBeenCalled()
  expect(JSON.parse(await readFile(file, 'utf8'))).toHaveLength(48)
})
