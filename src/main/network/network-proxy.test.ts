import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isReady: () => false, on: vi.fn() },
  session: {},
}))

import {
  PROXY_CORE_UNAVAILABLE_URL,
  applyInheritedNetworkProxyToChildApp,
  planNetworkProxy,
} from './network-proxy'

const original = { HTTPS_PROXY: 'http://corp:8080', NO_PROXY: 'corp.local' }

describe('planNetworkProxy', () => {
  it('off mode (default) restores the inherited proxy env and injects nothing', () => {
    const plan = planNetworkProxy(
      { networkProxyMode: 'off', networkProxyUrl: '', networkProxyBypass: '' },
      original,
    )
    expect(plan.electron).toEqual({ mode: 'system' })
    expect(plan.env.HTTPS_PROXY).toBe('http://corp:8080')
    expect(plan.env.NO_PROXY).toBe('corp.local')
    expect(plan.env.HTTP_PROXY).toBeUndefined()
  })

  it('direct mode clears every proxy variable', () => {
    const plan = planNetworkProxy(
      { networkProxyMode: 'direct', networkProxyUrl: '', networkProxyBypass: '' },
      original,
    )
    expect(plan.electron).toEqual({ mode: 'direct' })
    expect(
      Object.entries(plan.env).filter(
        ([key, v]) => /proxy/i.test(key) && !key.startsWith('CCLINK') && v !== undefined,
      ),
    ).toEqual([])
  })

  it('manual http proxy covers env and browser, keeps loopback direct', () => {
    const plan = planNetworkProxy(
      {
        networkProxyMode: 'manual',
        networkProxyUrl: 'http://127.0.0.1:7890',
        networkProxyBypass: '*.cn',
      },
      original,
    )
    expect(plan.error).toBeUndefined()
    expect(plan.env.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(plan.env.https_proxy).toBe('http://127.0.0.1:7890')
    expect(plan.env.NO_PROXY).toBe('localhost,127.0.0.1,::1,*.cn')
    expect(plan.electron).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: '<local>;localhost;127.0.0.1;[::1];*.cn',
    })
  })

  it('manual socks proxy only sets ALL_PROXY and warns about the agent', () => {
    const plan = planNetworkProxy(
      {
        networkProxyMode: 'manual',
        networkProxyUrl: 'socks5://127.0.0.1:7891',
        networkProxyBypass: '',
      },
      original,
    )
    expect(plan.env.ALL_PROXY).toBe('socks5h://127.0.0.1:7891')
    expect(plan.env.HTTPS_PROXY).toBeUndefined()
    expect(plan.warning).toContain('Agent')
  })

  it('invalid manual proxy surfaces an error instead of silently going direct', () => {
    const plan = planNetworkProxy(
      { networkProxyMode: 'manual', networkProxyUrl: 'nope', networkProxyBypass: '' },
      original,
    )
    expect(plan.mode).toBe('manual')
    expect(plan.error).toContain('代理未生效')
    expect(plan.electron).toEqual({ mode: 'system' })
  })
})

describe('planNetworkProxy core mode', () => {
  it('routes Studio through the built-in core port', () => {
    const plan = planNetworkProxy(
      { networkProxyMode: 'core', networkProxyUrl: '', networkProxyBypass: '' },
      original,
      { coreUrl: 'http://127.0.0.1:17890' },
    )
    expect(plan.mode).toBe('core')
    expect(plan.error).toBeUndefined()
    expect(plan.env.HTTPS_PROXY).toBe('http://127.0.0.1:17890')
    expect(plan.electron.proxyRules).toBe('http://127.0.0.1:17890')
  })

  it('fails closed instead of going direct when the core is unavailable', () => {
    const plan = planNetworkProxy(
      { networkProxyMode: 'core', networkProxyUrl: '', networkProxyBypass: '' },
      original,
      { coreUrl: null },
    )
    expect(plan.electron.mode).toBe('fixed_servers')
    expect(plan.electron.proxyRules).toBe(PROXY_CORE_UNAVAILABLE_URL)
    expect(plan.env.HTTPS_PROXY).toBe(PROXY_CORE_UNAVAILABLE_URL)
    expect(plan.error).toContain('不会改成直连')
  })
})

describe('applyInheritedNetworkProxyToChildApp', () => {
  it('passes the manual proxy to helper Electron processes', () => {
    const appendSwitch = vi.fn()
    const fakeApp = { commandLine: { appendSwitch } } as never
    applyInheritedNetworkProxyToChildApp(fakeApp, {
      CCLINK_STUDIO_PROXY_MODE: 'manual',
      CCLINK_STUDIO_PROXY_RULES: 'http://127.0.0.1:7890',
      CCLINK_STUDIO_PROXY_BYPASS: '<local>;localhost',
    })
    expect(appendSwitch).toHaveBeenCalledWith('proxy-server', 'http://127.0.0.1:7890')
    expect(appendSwitch).toHaveBeenCalledWith('proxy-bypass-list', '<local>;localhost')
  })

  it('forces direct for helper processes in direct mode', () => {
    const appendSwitch = vi.fn()
    applyInheritedNetworkProxyToChildApp({ commandLine: { appendSwitch } } as never, {
      CCLINK_STUDIO_PROXY_MODE: 'direct',
    })
    expect(appendSwitch).toHaveBeenCalledWith('no-proxy-server')
  })
})
