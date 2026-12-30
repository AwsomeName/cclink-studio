import { expect, it } from 'vitest'
import {
  generalDeclarativeSettingsSchema,
  toGeneralDeclarativeSettings,
} from './settings-declarative-schema'
import { DEFAULT_SETTINGS } from './settings-constants'
import { parseSettingsUpdate } from './ipc/settings-schema'
import { voiceBarIpcContracts } from './voice-bar-contract'
it('accepts a legacy voice section and rejects unknown modes and sizes', () => {
  const legacy = {
    ...toGeneralDeclarativeSettings(DEFAULT_SETTINGS),
    voiceInput: { voiceInputDeviceId: '', voiceInputSilenceTimeoutSec: 60 },
  }
  expect(generalDeclarativeSettingsSchema.parse(legacy).voiceInput).toEqual(legacy.voiceInput)
  for (const patch of [
    { voiceBarMode: 'loud' },
    { voiceBarLastOnMode: 'off' },
    { voiceBarSize: 44 },
  ]) {
    expect(() => parseSettingsUpdate(patch)).toThrow()
    expect(() =>
      generalDeclarativeSettingsSchema.parse({
        ...legacy,
        voiceInput: { ...legacy.voiceInput, ...patch },
      }),
    ).toThrow()
  }
})
it('rejects untrusted coordinates, modes and scope overrides', () => {
  expect(() =>
    voiceBarIpcContracts.command.parseArgs([{ type: 'toggle', accountScope: 'local' }]),
  ).toThrow()
  expect(() =>
    voiceBarIpcContracts.command.parseArgs([{ type: 'set-mode', mode: 'other' }]),
  ).toThrow()
  expect(() =>
    voiceBarIpcContracts.layout.parseArgs([
      {
        center: { x: 0, y: 0, width: Infinity, height: 50 },
        composerTop: null,
        topbarBottom: 45,
        theme: 'dark',
        occluders: [],
      },
    ]),
  ).toThrow()
})
