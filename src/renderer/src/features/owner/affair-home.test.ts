import { describe, expect, it } from 'vitest'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import { defaultHome, homeMatches, homeOf, homeOptions } from './affair-home'

const spaces: FixedSpaces = {
  version: 1,
  personal: { workspacePath: '/me/我的空间', projectId: 'p-me' },
  company: { workspacePath: '/co/acme', projectId: 'p-acme' },
  legacyDefaultPath: '',
}
const local = (path: string) => ({ kind: 'local' as const, path })

describe('affair home (ADR 0042)', () => {
  it('defaults to the local project in the top bar and records fixed spaces by identity', () => {
    expect(defaultHome(local('/work/site'), spaces).home).toMatchObject({
      kind: 'local',
      path: '/work/site',
      label: 'site',
    })
    expect(defaultHome(local('/me/我的空间'), spaces).home).toEqual({ kind: 'personal' })
    expect(defaultHome(local('/co/acme'), spaces).home).toMatchObject({
      kind: 'company',
      projectId: 'p-acme',
    })
  })

  it('falls back to My Space with a reason when no local project is open', () => {
    const remote = defaultHome(
      {
        kind: 'remote',
        transport: 'cclink',
        endpointId: 'e',
        workspaceId: 'w',
        path: '/srv/x',
      },
      spaces,
    )
    expect(remote.home).toEqual({ kind: 'personal' })
    expect(remote.reason).toContain('远程')
    expect(defaultHome({ kind: 'global' }, spaces).reason).toContain('未归档')
  })

  it('lists an affair only under its home; legacy affairs read as My Space', () => {
    const site = { kind: 'local' as const, path: '/work/site' }
    expect(homeMatches(site, local('/work/site'), spaces)).toBe(true)
    expect(homeMatches(site, local('/work/other'), spaces)).toBe(false)
    expect(homeMatches(homeOf({}), local('/me/我的空间'), spaces)).toBe(true)
    expect(homeMatches(homeOf({}), local('/work/site'), spaces)).toBe(false)
  })

  it('keeps a company affair with the company it was made for after rebinding', () => {
    const old = { kind: 'company' as const, projectId: 'p-old' }
    expect(homeMatches(old, local('/co/acme'), spaces)).toBe(false)
  })

  it('offers My Space, the company and open local projects, never twice', () => {
    const options = homeOptions(spaces, ['/me/我的空间', '/co/acme', '/work/site'], {
      kind: 'personal',
    })
    expect(options.map((o) => o.kind)).toEqual(['personal', 'company', 'local'])
  })
})
