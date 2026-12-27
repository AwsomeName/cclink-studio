import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { HostStatusItem } from './HostStatusItem'
import { resetRemoteHostToneCacheForTests } from '../../utils/remote-host-tone'

const selected = vi.fn()
vi.mock('./HostsRuntime', () => ({ useInHosts: () => true }))
vi.mock('./host-entries', () => ({ useSelectedHostEntry: () => selected() }))
vi.mock('./host-terminals', () => ({ useHostTerminalCounts: () => ({}) }))
vi.mock('../cclink-remote/cclink-agent-host-status', () => ({
  useAgentHostStatusStore: () => 'self',
}))

const codexhost = { machine: { id: '11111111-1111-4111-8111-111111111111', originKind: 'lan' } }
const cclink = { server: { id: 'mac-1' } }

function render(entry: object) {
  vi.stubGlobal('React', React)
  selected.mockReturnValue({ id: 'row-id', name: 'Dev', status: 'online', ...entry })
  return renderToStaticMarkup(<HostStatusItem />)
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetRemoteHostToneCacheForTests()
})

it('uses the endpoint rather than the host row ID for a single remote channel', () => {
  expect(render({ codexhost })).toContain('var(--remote-host-violet)')
  expect(render({ cclink })).toContain('var(--remote-host-amber)')
})

it.each([
  { local: true },
  { ssh: { id: 'ssh' } },
  { codexhost, cclink },
  { codexhost: { machine: { id: 'loop', originKind: 'loopback' } } },
  { cclink: { server: { id: 'self' } } },
])('keeps the generic glyph for local, SSH or aggregated entries %#', (entry) => {
  const html = render(entry)
  expect(html).toContain('<svg')
  expect(html).not.toContain('remote-host-icon')
})
