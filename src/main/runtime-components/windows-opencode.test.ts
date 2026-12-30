import { expect, it } from 'vitest'
import type { ModelConnection } from '../../shared/model-connections'
import { firstWindowsBinding, windowsOpenCodeEnvironment } from './windows-opencode'

it('keeps user paths and credentials away from the bundled OpenCode', () => {
  const env = windowsOpenCodeEnvironment('/isolated', {
    SystemRoot: 'D:\\Windows',
    USERPROFILE: 'C:\\Users\\someone',
    APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
    OPENAI_API_KEY: 'secret',
  })
  expect(JSON.stringify(env)).not.toMatch(/someone|secret/)
  expect(env.SystemRoot).toBe('D:\\Windows')
  expect(env.PATH).toContain('D:\\Windows\\System32')
  expect(env.USERPROFILE).toBe('/isolated')
})

it('makes the first Windows key the OpenCode default and never replaces an existing choice', () => {
  const models = ['deepseek-v4-pro', 'deepseek-flash']
  const binding = firstWindowsBinding([], models, 'g1', 'win32')
  expect(binding).toEqual({
    model: 'deepseek-flash',
    effort: 'default',
    generation: 'g1',
    preferred: true,
  })
  expect(firstWindowsBinding([], models, 'g1', 'darwin')).toBeUndefined()
  expect(firstWindowsBinding([], [], 'g1', 'win32')).toBeUndefined()
  const linked = { bindings: { opencode: binding } } as ModelConnection
  expect(firstWindowsBinding([linked], models, 'g2', 'win32')).toBeUndefined()
})
