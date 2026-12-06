import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GIT_SYNC_PREFS,
  commitWarningLimits,
  extraExcludeProblem,
  parseExtraExcludes,
  parseGitSyncPrefs,
} from './git-sync-prefs'

describe('git sync prefs', () => {
  it('defaults to no automatic fetch, the 500/20 reminder and ADR 0026 project sync limits', () => {
    expect(parseGitSyncPrefs(undefined)).toEqual({
      fetchInterval: 'off',
      commitWarning: '500-20',
      syncSchedule: 'enter-hourly',
      extraExcludes: [],
      maxFileMB: 50,
      deletionLimit: 20,
      textConflict: 'ai',
    })
  })
  it('falls back to defaults for damaged values instead of loosening anything', () => {
    expect(
      parseGitSyncPrefs({
        fetchInterval: 'every-second',
        commitWarning: 1,
        syncSchedule: 'never',
        maxFileMB: 500,
        deletionLimit: 0,
        textConflict: 'overwrite',
        extraExcludes: 'exports/',
      }),
    ).toEqual(DEFAULT_GIT_SYNC_PREFS)
    const kept = parseGitSyncPrefs({
      fetchInterval: 'hourly',
      syncSchedule: 'manual',
      maxFileMB: 10,
      deletionLimit: 5,
      textConflict: 'keep-both',
      extraExcludes: ['exports/', '!/.env', '../x'],
    })
    expect(kept).toMatchObject({
      fetchInterval: 'hourly',
      syncSchedule: 'manual',
      maxFileMB: 10,
      deletionLimit: 5,
      textConflict: 'keep-both',
      extraExcludes: ['exports/'],
    })
  })
  it('only lets extra excludes leave more out', () => {
    for (const ok of ['exports/', '*.mov', '/草稿/旧版.md'])
      expect(extraExcludeProblem(ok)).toBeNull()
    for (const bad of ['', '!/.env', '# c', '../a', 'a/../b', '.git', '/.git/config', 'a\u0007'])
      expect(extraExcludeProblem(bad)).not.toBeNull()
    expect(extraExcludeProblem('x'.repeat(261))).not.toBeNull()
    expect(parseExtraExcludes('exports/\n\n exports/ \n!/.env\n*.mov')).toEqual({
      rules: ['exports/', '*.mov'],
      problems: ['!/.env：不能用 ! 把已排除的内容加回来'],
    })
  })
  it('reads the reminder limits', () => {
    expect(commitWarningLimits('off')).toBeNull()
    expect(commitWarningLimits('1000-50')).toEqual({ lines: 1000, files: 50 })
  })
})
