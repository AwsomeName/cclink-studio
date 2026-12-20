import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let profile: string
beforeEach(() => {
  vi.resetModules()
  profile = mkdtempSync(join(tmpdir(), 'studio-mode-'))
})
afterEach(() => rmSync(profile, { recursive: true, force: true }))

it('runs the requested compatibility path even without Electron bootstrap', async ({ task }) => {
  const mode = await import('./browser-automation-mode')
  expect(mode.onDemandAutomation).toBe(task.file.projectName !== 'legacy-cdp')
})

it.each([
  undefined,
  '{',
  'null',
  '{}',
  '{"browserAutomationMode":"on-demand"}',
  '{"browserAutomationMode":"legacy"}',
  '{"browserAutomationMode":["legacy-cdp"]}',
])('keeps remote debugging off for %s', async (settings) => {
  if (settings) writeFileSync(join(profile, 'settings.json'), settings)
  const mode = await import('./browser-automation-mode')
  mode.initializeBrowserAutomationMode(profile)
  expect(mode.onDemandAutomation).toBe(true)
})

it('only selects legacy CDP at startup, never mid-task', async () => {
  const path = join(profile, 'settings.json')
  writeFileSync(path, '{"browserAutomationMode":"legacy-cdp"}')
  const mode = await import('./browser-automation-mode')
  mode.initializeBrowserAutomationMode(profile)
  expect(mode.onDemandAutomation).toBe(false)
  writeFileSync(path, '{"browserAutomationMode":"on-demand"}')
  mode.initializeBrowserAutomationMode(profile)
  expect(mode.onDemandAutomation).toBe(false)
  vi.resetModules()
  const restarted = await import('./browser-automation-mode')
  restarted.initializeBrowserAutomationMode(profile)
  expect(restarted.onDemandAutomation).toBe(true)
})
