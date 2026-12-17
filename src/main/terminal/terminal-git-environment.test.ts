import { describe, expect, it } from 'vitest'
import { withTerminalGitDefaults } from './terminal-git-environment'

describe('withTerminalGitDefaults', () => {
  it('defaults to readable paths without changing the parent environment', () => {
    const env = { LANG: 'zh_CN.UTF-8' }
    const result = withTerminalGitDefaults(env)
    expect(result).toEqual({
      LANG: 'zh_CN.UTF-8',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.quotepath',
      GIT_CONFIG_VALUE_0: 'false',
    })
    expect(env).toEqual({ LANG: 'zh_CN.UTF-8' })
    expect(withTerminalGitDefaults(result)).toEqual(result)
  })

  it('appends after existing pairs, preserving empty values and git -c parameters', () => {
    const env = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'color.ui',
      GIT_CONFIG_VALUE_0: 'auto',
      GIT_CONFIG_KEY_1: 'credential.helper',
      GIT_CONFIG_VALUE_1: '',
      GIT_CONFIG_PARAMETERS: "'core.quotePath=true'",
    }
    expect(withTerminalGitDefaults(env)).toEqual({
      ...env,
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_2: 'core.quotepath',
      GIT_CONFIG_VALUE_2: 'false',
    })
  })

  it('respects an explicit quotePath even before other settings', () => {
    const env = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'Core.quotePath',
      GIT_CONFIG_VALUE_0: 'true',
      GIT_CONFIG_KEY_1: 'color.ui',
      GIT_CONFIG_VALUE_1: 'always',
    }
    expect(withTerminalGitDefaults(env)).toEqual(env)
  })

  it.each([
    { GIT_CONFIG_COUNT: '-1' },
    { GIT_CONFIG_COUNT: '1x' },
    { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'color.ui' },
    { GIT_CONFIG_COUNT: '1', GIT_CONFIG_VALUE_0: 'auto' },
    { GIT_CONFIG_KEY_0: 'color.ui' },
    { GIT_CONFIG_COUNT: '0', GIT_CONFIG_VALUE_0: '' },
  ])('leaves incomplete or conflicting configuration untouched (%j)', (env) => {
    expect(withTerminalGitDefaults(env)).toEqual(env)
  })
})
