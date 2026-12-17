import { describe, expect, it } from 'vitest'
import { decideAcpDelegationPermission } from './acp-delegation-permission'

const PROJECT_ROOT = '/Users/dev/project-a'

function createFakeRealpath(
  entries: Record<string, string>,
  existingDirs: ReadonlyArray<string> = [PROJECT_ROOT, '/Users/dev', '/Users', '/'],
): (p: string) => Promise<string> {
  const existing = new Set(existingDirs)
  return async (target: string): Promise<string> => {
    if (target in entries) return entries[target]
    if (existing.has(target)) return target
    const error = new Error(`ENOENT: no such file or directory, realpath '${target}'`) as Error & {
      code?: string
    }
    error.code = 'ENOENT'
    throw error
  }
}

describe('decideAcpDelegationPermission (ADR 0047)', () => {
  it('honours the full grant for delegated edits while preserving review-only tasks', async () => {
    const input = {
      kind: 'edit',
      locations: [{ path: '../note.md' }],
      projectRoot: PROJECT_ROOT,
      fullAccess: true,
      realpath: createFakeRealpath({}),
    }
    expect(await decideAcpDelegationPermission({ ...input, mode: 'edit' })).toMatchObject({
      allowed: true,
    })
    expect(await decideAcpDelegationPermission({ ...input, mode: 'review' })).toMatchObject({
      allowed: false,
    })
  })
  it('allows read and search inside project and when locations are omitted', async () => {
    const realpath = createFakeRealpath({
      '/Users/dev/project-a/src/index.ts': '/Users/dev/project-a/src/index.ts',
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'read',
        locations: [{ path: 'src/index.ts' }],
        mode: 'review',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'read',
      allowed: true,
      reason: 'in-project',
      paths: ['/Users/dev/project-a/src/index.ts'],
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'search',
        locations: [{ path: PROJECT_ROOT }],
        mode: 'review',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'search',
      allowed: true,
      reason: 'in-project',
      paths: [PROJECT_ROOT],
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'read',
        locations: null,
        mode: 'review',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'read',
      allowed: true,
      reason: 'no-location',
      paths: [],
    })
  })

  it('denies read and search outside project, including .. traversal and prefix collisions', async () => {
    const realpath = createFakeRealpath({
      '/Users/dev/other/secret.txt': '/Users/dev/other/secret.txt',
      '/Users/dev/project-a-sibling/file.ts': '/Users/dev/project-a-sibling/file.ts',
      '/Users/dev/project-a/readme.md': '/Users/dev/project-a/readme.md',
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'read',
        locations: [{ path: '../other/secret.txt' }],
        mode: 'edit',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'read',
      allowed: false,
      reason: 'outside-project',
      paths: ['/Users/dev/other/secret.txt'],
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'search',
        locations: [{ path: 'readme.md' }, { path: '/Users/dev/project-a-sibling/file.ts' }],
        mode: 'review',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'search',
      allowed: false,
      reason: 'outside-project',
      paths: ['/Users/dev/project-a/readme.md', '/Users/dev/project-a-sibling/file.ts'],
    })
  })

  it('denies symlinks inside project that resolve outside project root', async () => {
    const realpath = createFakeRealpath({
      '/Users/dev/project-a/link-file.txt': '/etc/passwd',
      '/Users/dev/project-a/link-dir': '/private/tmp/external',
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'read',
        locations: [{ path: 'link-file.txt' }],
        mode: 'review',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'read',
      allowed: false,
      reason: 'outside-project',
      paths: ['/etc/passwd'],
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'edit',
        locations: [{ path: 'link-dir/new-note.md' }],
        mode: 'edit',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'edit',
      allowed: false,
      reason: 'outside-project',
      paths: ['/private/tmp/external/new-note.md'],
    })
  })

  it('allows creating new files in non-existent subdirectories inside project in edit mode', async () => {
    const realpath = createFakeRealpath({}, [
      PROJECT_ROOT,
      '/Users/dev/project-a/docs',
      '/Users/dev',
      '/Users',
      '/',
    ])

    await expect(
      decideAcpDelegationPermission({
        kind: 'edit',
        locations: [{ path: 'docs/2026/design/summary.md' }],
        mode: 'edit',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'edit',
      allowed: true,
      reason: 'in-project',
      paths: ['/Users/dev/project-a/docs/2026/design/summary.md'],
    })
  })

  it('enforces edit, delete, and move rules for review mode, missing locations, and multi-path moves', async () => {
    const realpath = createFakeRealpath({
      '/Users/dev/project-a/a.md': '/Users/dev/project-a/a.md',
      '/Users/dev/project-a/b.md': '/Users/dev/project-a/b.md',
    })

    for (const kind of ['edit', 'delete', 'move'] as const) {
      await expect(
        decideAcpDelegationPermission({
          kind,
          locations: [{ path: 'a.md' }],
          mode: 'review',
          projectRoot: PROJECT_ROOT,
          realpath,
        }),
      ).resolves.toEqual({
        kind,
        allowed: false,
        reason: 'review-mode',
        paths: ['/Users/dev/project-a/a.md'],
      })

      await expect(
        decideAcpDelegationPermission({
          kind,
          locations: [],
          mode: 'edit',
          projectRoot: PROJECT_ROOT,
          realpath,
        }),
      ).resolves.toEqual({
        kind,
        allowed: false,
        reason: 'no-location',
        paths: [],
      })
    }

    await expect(
      decideAcpDelegationPermission({
        kind: 'move',
        locations: [{ path: 'a.md' }, { path: 'b.md' }],
        mode: 'edit',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'move',
      allowed: true,
      reason: 'in-project',
      paths: ['/Users/dev/project-a/a.md', '/Users/dev/project-a/b.md'],
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'move',
        locations: [{ path: 'a.md' }, { path: '../escaped.md' }],
        mode: 'edit',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'move',
      allowed: false,
      reason: 'outside-project',
      paths: ['/Users/dev/project-a/a.md', '/Users/dev/escaped.md'],
    })
  })

  it('allows execute only in edit mode and denies in review mode', async () => {
    const realpath = createFakeRealpath({})

    await expect(
      decideAcpDelegationPermission({
        kind: 'execute',
        locations: undefined,
        mode: 'review',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'execute',
      allowed: false,
      reason: 'review-mode',
      paths: [],
    })

    await expect(
      decideAcpDelegationPermission({
        kind: 'execute',
        locations: undefined,
        mode: 'edit',
        projectRoot: PROJECT_ROOT,
        realpath,
      }),
    ).resolves.toEqual({
      kind: 'execute',
      allowed: true,
      reason: 'execute-allowed',
      paths: [],
    })
  })

  it('allows fetch and think, and denies other or unknown kinds in both modes', async () => {
    const realpath = createFakeRealpath({})

    for (const mode of ['review', 'edit'] as const) {
      for (const kind of ['fetch', 'think'] as const) {
        await expect(
          decideAcpDelegationPermission({
            kind,
            locations: undefined,
            mode,
            projectRoot: PROJECT_ROOT,
            realpath,
          }),
        ).resolves.toEqual({
          kind,
          allowed: true,
          reason: 'no-location',
          paths: [],
        })
      }

      for (const kind of ['other', 'switch_mode', 'custom_tool', null] as const) {
        await expect(
          decideAcpDelegationPermission({
            kind,
            locations: undefined,
            mode,
            projectRoot: PROJECT_ROOT,
            realpath,
          }),
        ).resolves.toEqual({
          kind,
          allowed: false,
          reason: 'kind-denied',
          paths: [],
        })
      }
    }
  })
})
