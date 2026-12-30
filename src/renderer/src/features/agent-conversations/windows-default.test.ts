import { afterEach, expect, it, vi } from 'vitest'
import { OPEN_CODE_BINDING } from '@shared/agent-runtime'
import { useSettingsStore } from '../../stores/settings-store'
import { newLocalRuntime } from './runtime-default'

afterEach(() => {
  vi.unstubAllGlobals()
  useSettingsStore.setState(useSettingsStore.getInitialState(), true)
})

it('starts Windows chats with OpenCode unless the user saved an order', () => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  expect(newLocalRuntime().runtimeBinding).toEqual({ kind: 'codex' })
  vi.stubGlobal('navigator', { platform: 'Win32' })
  expect(newLocalRuntime()).toEqual({ runtimeBinding: OPEN_CODE_BINDING })
  useSettingsStore.setState((state) => ({
    settings: { ...state.settings, runtimeOrders: { local: ['claude-local'] } },
  }))
  expect(newLocalRuntime().runtimeBinding).toEqual({ kind: 'claude-local' })
})
