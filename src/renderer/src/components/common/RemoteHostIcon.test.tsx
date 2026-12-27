import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { IconBookmark, IconCloud, IconMonitor } from './Icons'
import { RemoteHostIcon } from './RemoteHostIcon'
import { remoteHostColor, resetRemoteHostToneCacheForTests } from '../../utils/remote-host-tone'

afterEach(resetRemoteHostToneCacheForTests)

it('renders a neutral icon without registering a whitespace identity', () => {
  const html = renderToStaticMarkup(
    <RemoteHostIcon host={{ transport: 'cclink', endpointId: '  ' }} size={15} />,
  )
  expect(html).toContain('stroke="currentColor"')
  expect(html).not.toContain('color:')
})

it('keeps the same tone across projects, renames and reopening in a different order', () => {
  const first = remoteWorkspaceRef(
    { endpointId: 'host-1', endpointName: 'Office', workspaceId: 'one', path: '/one' },
    'codexhost',
  )
  const second = { ...first, workspaceId: 'two', path: '/two' }
  const renamed = { ...first, endpointName: 'Home' }
  const another = { ...first, endpointId: 'host-2' }
  const color = remoteHostColor(first)
  expect(remoteHostColor(another)).not.toBe(color)
  expect([second, renamed, first].map(remoteHostColor)).toEqual([color, color, color])
})

it('separates transports with identical endpoint IDs', () => {
  const endpointId = 'host-1'
  expect(remoteHostColor({ transport: 'codexhost', endpointId })).toBe('var(--remote-host-lime)')
  expect(remoteHostColor({ transport: 'cclink', endpointId })).toBe('var(--remote-host-amber)')
})

it('uses all eight tones and separates the two transports for identical endpoint IDs', () => {
  const colors = new Set<string>()
  for (let i = 0; i < 64; i++) {
    const endpointId = `host-${i}`
    const color = remoteHostColor({ transport: 'codexhost', endpointId })
    if (!color) throw new Error(`Missing color for ${endpointId}`)
    expect(color).not.toBe(remoteHostColor({ transport: 'cclink', endpointId }))
    colors.add(color)
  }
  expect(colors.size).toBe(8)
})

it.each([
  ['cclink', false, IconCloud],
  ['codexhost', false, IconMonitor],
  ['cclink', true, IconBookmark],
  ['codexhost', true, IconBookmark],
] as const)('colors the existing %s glyph directly (pinned %s)', (transport, pinned, Icon) => {
  const host = { transport, endpointId: 'host-1' }
  const html = renderToStaticMarkup(<RemoteHostIcon host={host} size={13} pinned={pinned} />)
  expect(html).toContain('stroke="currentColor"')
  expect(html).toEqual(
    renderToStaticMarkup(
      <Icon className="remote-host-icon" size={13} style={{ color: remoteHostColor(host) }} />,
    ),
  )
})
