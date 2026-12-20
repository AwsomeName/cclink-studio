import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Vitest's legacy project exercises services without starting Electron.
declare const __STUDIO_TEST_LEGACY_CDP__: boolean
export let onDemandAutomation =
  typeof __STUDIO_TEST_LEGACY_CDP__ === 'undefined' || !__STUDIO_TEST_LEGACY_CDP__
let initialized = false

// Chromium needs its switches before app.ready, earlier than SettingsService.loadState.
// Read only the saved choice, once per process. Runtime failures never open a port.
export function initializeBrowserAutomationMode(userData: string): void {
  if (initialized) return
  initialized = true
  onDemandAutomation = true
  try {
    const settings: unknown = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
    if (settings && typeof settings === 'object' && 'browserAutomationMode' in settings) {
      onDemandAutomation = settings.browserAutomationMode !== 'legacy-cdp'
    }
  } catch {
    // New, unreadable or corrupted profile. SettingsService owns recovery and writes.
  }
}
