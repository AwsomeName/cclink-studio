import { beforeEach, describe, expect, it, vi } from 'vitest'

const responses: Record<string, () => Promise<Record<string, unknown>>> = {}

vi.mock('../agent-core/backends/codex-app-server', () => ({
  CodexAppServer: class {
    start = async () => {}
    stop = async () => {}
    close = () => {}
    getDiagnostic = () => ({ runtimeVersion: '0.174.0' })
    request = (method: string) => responses[method]!()
  },
}))

const { probeLocalCodex } = await import('./local-slot-adapter')
const rpcFailure = () => Promise.reject(new Error('Codex 拒绝协议请求（RPC -32603）'))
const quota = async () => ({ rateLimits: { primary: { usedPercent: 48 }, planType: 'prolite' } })

describe('probeLocalCodex', () => {
  beforeEach(() => {
    for (const key of Object.keys(responses)) delete responses[key]
  })

  it('still reports quota when the account read fails', async () => {
    responses['account/read'] = rpcFailure
    responses['account/rateLimits/read'] = quota
    const runtime = await probeLocalCodex(new AbortController().signal, () => 1)
    expect(runtime.status).toBe('ready')
    expect(runtime.accounts[0]?.windows[0]?.usedPercent).toBe(48)
    expect(runtime.detail).toContain('账号信息读取失败')
    expect(runtime.errorCode).toBeNull()
  })

  it('fails the probe only when both account and quota reads fail', async () => {
    responses['account/read'] = rpcFailure
    responses['account/rateLimits/read'] = rpcFailure
    await expect(probeLocalCodex(new AbortController().signal, () => 1)).rejects.toThrow('-32603')
  })

  it('keeps the not-logged-in result when the account read succeeds with no account', async () => {
    responses['account/read'] = async () => ({ account: null })
    responses['account/rateLimits/read'] = quota
    const runtime = await probeLocalCodex(new AbortController().signal, () => 1)
    expect(runtime.status).toBe('not-logged-in')
  })
})
