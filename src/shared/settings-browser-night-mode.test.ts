import { describe, expect, it } from 'vitest'
import { parseSettingsKey, parseSettingsUpdate } from './ipc/settings-schema'
import { DEFAULT_SETTINGS } from './settings-constants'
import {
  diffGeneralDeclarativeSettings,
  GENERAL_FIELD_PATHS,
  generalDeclarativeSettingsSchema,
  toGeneralDeclarativeSettings,
} from './settings-declarative-schema'

describe('browserNightMode settings', () => {
  it('defaults off and accepts only boolean IPC updates', () => {
    expect(DEFAULT_SETTINGS.browserNightMode).toBe(false)
    expect(parseSettingsKey('browserNightMode')).toBe('browserNightMode')
    expect(parseSettingsUpdate({ browserNightMode: true })).toEqual({ browserNightMode: true })
    expect(() => parseSettingsUpdate({ browserNightMode: 'true' })).toThrow()
  })

  it('round trips general.json and preserves the current preference for legacy files', () => {
    const enabled = { ...DEFAULT_SETTINGS, browserNightMode: true }
    const file = toGeneralDeclarativeSettings(enabled)
    expect(GENERAL_FIELD_PATHS.browserNightMode).toBe('browser.browserNightMode')
    expect(file.browser.browserNightMode).toBe(true)
    const parsed = generalDeclarativeSettingsSchema.parse(file)
    expect(diffGeneralDeclarativeSettings(DEFAULT_SETTINGS, parsed)).toEqual({
      browserNightMode: true,
    })
    delete file.browser.browserNightMode
    expect(
      diffGeneralDeclarativeSettings(enabled, generalDeclarativeSettingsSchema.parse(file)),
    ).toEqual({})
    expect(() =>
      generalDeclarativeSettingsSchema.parse({
        ...file,
        browser: { ...file.browser, browserNightMode: 1 },
      }),
    ).toThrow()
  })
})
