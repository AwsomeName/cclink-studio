import { describe, expect, it } from 'vitest'
import {
  findForbiddenCclinkStudioPaths,
  updateCclinkStudioExcludeBlock,
} from './cclink-studio-path-policy'

describe('CCLink Studio tracked path policy', () => {
  it('allows only the exact portable settings path, never identity or local state', () => {
    expect(
      findForbiddenCclinkStudioPaths([
        '.cclink-studio/workspace-settings.json',
        '.cclink-studio/project.json',
        '.cclink-studio/state/layout.json',
        '.cclink-studio/workspace-settings.json.bak',
      ]),
    ).toEqual([
      '.cclink-studio/project.json',
      '.cclink-studio/state/layout.json',
      '.cclink-studio/workspace-settings.json.bak',
    ])
  })

  it('allows only valid shared scheduled task JSON paths', () => {
    expect(
      findForbiddenCclinkStudioPaths([
        '.cclink-studio/shared/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json',
        '.cclink-studio/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json',
        '.cclink-studio/shared/scheduled-tasks/task.tmp',
        '.cclink-studio/shared/scheduled-tasks/nested/task.json',
      ]),
    ).toEqual([
      '.cclink-studio/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json',
      '.cclink-studio/shared/scheduled-tasks/task.tmp',
      '.cclink-studio/shared/scheduled-tasks/nested/task.json',
    ])
  })

  it('allows only day files of the project journal', () => {
    expect(
      findForbiddenCclinkStudioPaths([
        '.cclink-studio/shared/journal/2026-12-02.md',
        '.cclink-studio/shared/journal/notes.md',
        '.cclink-studio/shared/journal/sub/2026-12-02.md',
        '.cclink-studio/journal/2026-12-02.md',
      ]),
    ).toEqual([
      '.cclink-studio/shared/journal/notes.md',
      '.cclink-studio/shared/journal/sub/2026-12-02.md',
      '.cclink-studio/journal/2026-12-02.md',
    ])
  })

  it('updates its managed ignore block while preserving user rules', () => {
    const first = updateCclinkStudioExcludeBlock(
      'user-rule\n# CCLink Studio manual backup\n.cclink-studio/\n',
    )
    const second = updateCclinkStudioExcludeBlock(first)
    expect(second).toBe(first)
    expect(first).toContain('user-rule')
    expect(first).not.toContain('\n.cclink-studio/\n')
    expect(first).toContain('!/.cclink-studio/shared/scheduled-tasks/*.json')
  })
})
