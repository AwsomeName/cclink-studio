import { describe, expect, it } from 'vitest'
import {
  COMPONENT_SETUP_PAGE_VERSION,
  shouldOpenComponentSetupForVersion,
  shouldOpenComponentSetupPage,
} from './use-component-setup-onboarding'

describe('component setup onboarding', () => {
  it('opens only before the current setup page version has been seen', () => {
    expect(shouldOpenComponentSetupPage(0)).toBe(true)
    expect(shouldOpenComponentSetupPage(1)).toBe(true)
    expect(shouldOpenComponentSetupPage(COMPONENT_SETUP_PAGE_VERSION)).toBe(false)
    expect(shouldOpenComponentSetupPage(COMPONENT_SETUP_PAGE_VERSION + 1)).toBe(false)
  })

  it('does not hijack existing system/custom v2 users into settings when managed Claude is unused', () => {
    expect(
      shouldOpenComponentSetupForVersion({
        seenVersion: 2,
        claudeRuntimeSource: 'system',
        hasManagedRuntimeInstalled: false,
        sdkHealth: 'not-installed',
      }),
    ).toBe(false)
    expect(
      shouldOpenComponentSetupForVersion({
        seenVersion: 2,
        claudeRuntimeSource: 'custom',
        hasManagedRuntimeInstalled: false,
        sdkHealth: 'not-installed',
      }),
    ).toBe(false)
  })

  it('opens on v2 upgrade when managed Claude is selected or already installed and SDK is missing', () => {
    expect(
      shouldOpenComponentSetupForVersion({
        seenVersion: 2,
        claudeRuntimeSource: 'managed',
        hasManagedRuntimeInstalled: false,
        sdkHealth: 'not-installed',
      }),
    ).toBe(true)
    expect(
      shouldOpenComponentSetupForVersion({
        seenVersion: 2,
        claudeRuntimeSource: 'system',
        hasManagedRuntimeInstalled: true,
        sdkHealth: 'not-installed',
      }),
    ).toBe(true)
    expect(
      shouldOpenComponentSetupForVersion({
        seenVersion: 2,
        claudeRuntimeSource: 'managed',
        hasManagedRuntimeInstalled: true,
        sdkHealth: 'healthy',
      }),
    ).toBe(false)
  })
})
