import { describe, expect, it } from 'vitest'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import {
  defaultHome,
  homeGroups,
  homeMatches,
  homeNotRead,
  homeOf,
  homeOptions,
  homePath,
  homeTitle,
} from './affair-home'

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

  it('follows a moved project and lists a missing one under no project', () => {
    const site = { kind: 'local' as const, path: '/work/site', projectId: 'p-site', label: 'site' }
    const moved = { status: 'moved' as const, path: '/work/site-2' }
    expect(homeMatches(site, local('/work/site-2'), spaces, moved)).toBe(true)
    expect(homeMatches(site, local('/work/site'), spaces, moved)).toBe(false)
    expect(homeMatches(site, local('/work/site'), spaces, { status: 'missing' })).toBe(false)
    expect(homeTitle(site, moved)).toBe('site-2')
    expect(homeTitle(site, { status: 'missing' })).toBe('原项目找不到了 · site')
  })

  it('groups every affair once by home: My Space, company, projects, then missing ones', () => {
    const items = [
      { id: 'a', workspaceHome: { kind: 'local' as const, path: '/w/乙', label: '乙' } },
      { id: 'b' },
      { id: 'c', workspaceHome: { kind: 'local' as const, path: '/w/gone', label: 'gone' } },
      { id: 'd', workspaceHome: { kind: 'company' as const, projectId: 'p-acme', label: 'acme' } },
      { id: 'e', workspaceHome: { kind: 'local' as const, path: '/w/乙', label: '乙' } },
    ]
    const groups = homeGroups(items, { c: { status: 'missing' } })
    expect(groups.map((g) => [g.title, g.items.map((i) => i.id)])).toEqual([
      ['我的空间', ['b']],
      ['我的公司 · acme', ['d']],
      ['乙', ['a', 'e']],
      ['原项目找不到了 · gone', ['c']],
    ])
    expect(groups.at(-1)!.missing).toBe(true)
  })
})

describe('home options and reading (ADR 0042)', () => {
  it('offers closed recent projects after open ones, each once', () => {
    const options = homeOptions(spaces, ['/w/a'], { kind: 'personal' }, [
      '/w/a',
      '/w/b',
      '/co/acme',
    ])
    expect(options.map((o) => (o.kind === 'local' ? o.path : o.kind))).toEqual([
      'personal',
      'company',
      '/w/a',
      '/w/b',
    ])
  })

  it('flags a project home only when the agreement reads no folder in or around it', () => {
    const site = { kind: 'local' as const, path: '/w/site' }
    const grant = { id: '11111111-1111-4111-8111-111111111111', path: '/w/site/docs' }
    const key = 'folder:' + grant.id
    expect(homeNotRead(site, '/w/site', [], [grant])).toBe(true)
    expect(homeNotRead(site, '/w/site', [key], [grant])).toBe(false)
    expect(homeNotRead(site, '/w/site', [key], [{ ...grant, path: '/w/other' }])).toBe(true)
    expect(homeNotRead(site, '/w/site', [key], [{ ...grant, path: '/w' }])).toBe(false)
    expect(homeNotRead(site, '/w/site', undefined, [])).toBe(false)
    expect(homeNotRead({ kind: 'personal' }, '/me', [], [])).toBe(false)
    expect(homePath(site, spaces, { status: 'moved', path: '/w/site-2' })).toBe('/w/site-2')
    expect(homePath(site, spaces, { status: 'missing' })).toBeUndefined()
  })
})
