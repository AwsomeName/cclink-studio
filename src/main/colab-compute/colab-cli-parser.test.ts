import { describe, it, expect } from 'vitest'
import {
  missingSession,
  parseVersion,
  parseSessions,
  parseUsage,
  parseWhoami,
} from './colab-cli-parser'
import { gpuArgs } from './service'

describe('colab output', () => {
  it('reads usage and local / orphan assignments', () => {
    expect(
      parseUsage(
        'Current balance: 14.35 compute units\nUsage rate: 2.14/hr\nActive assignments: 2',
      ),
    ).toEqual({ balance: 14.35, rate: 2.14, assignments: 2 })
    expect(
      parseSessions(
        '[test] abc-1 | Hardware: T4 | Shape: High RAM | Variant: GPU | Status: BUSY (x)\n[?] unique-e | Hardware: H100 | Shape: default | Variant: GPU',
      ),
    ).toMatchObject([
      { name: 'test', shape: 'High RAM', status: 'BUSY (x)', orphan: false },
      { name: '?', endpoint: 'unique-e', orphan: true },
    ])
    expect(parseSessions('[colab] No active sessions found on server.')).toEqual([])
  })
  it('distinguishes an account, expired credentials, and malformed output', () => {
    expect(
      parseWhoami('Auth provider: oauth2\nEmail:  user@example.org\nExpires in: 3500s'),
    ).toEqual({ authenticated: true, email: 'user@example.org' })
    for (const text of [
      'invalid_grant',
      'Not logged in',
      'expired',
      'To authorize colab-cli, visit this URL in any browser:',
    ])
      expect(parseWhoami(text)).toEqual({ authenticated: false })
    for (const fn of [parseSessions, parseWhoami, parseUsage]) {
      expect(() => fn('unexpected text')).toThrow('unexpected text')
      expect(() => fn('')).toThrow()
      expect(() => fn('access_token=do-not-show')).not.toThrow(/do-not-show/)
    }
    expect(() =>
      parseSessions('[a] id | Hardware: L4 | Shape: S | Variant: GPU\nmalformed'),
    ).toThrow()
  })
  it('limits --high-mem to supported shapes', () => {
    for (const gpu of ['CPU', 'T4', 'A100'] as const)
      expect(gpuArgs({ gpu, highMem: true })).toContain('--high-mem')
    for (const gpu of ['L4', 'G4', 'H100'] as const)
      expect(gpuArgs({ gpu, highMem: true })).toEqual(['--gpu', gpu])
  })
})

const banner = [
  '[colab] A new version of Colab CLI is available: 0.9.2 (current: 0.8.1)',
  "[colab] You can run 'colab update --install' to upgrade in place.",
  "[colab] Run 'uv tool upgrade google-colab-cli' to update.",
  '[colab] To silence this check, set "enable_update_check": false in ~/.config/colab-cli/settings.json',
  '[colab] Notice: preview expired',
  '\u001b[33mWarning: preview expired\u001b[0m',
  '',
].join('\r\n')
it('reads the installed version and labelled values in noisy multi-line output', () => {
  expect(parseVersion(banner + 'Version: 0.8.1')).toBe('0.8.1')
  const who =
    banner +
    'Auth provider: oauth2\nEmail: expired@example.org\nAudience: x\nExpires in: 53m\nScopes:\n - https://example.org'
  expect(parseWhoami(who)).toEqual({ authenticated: true, email: 'expired@example.org' })
  expect(parseWhoami(who.replace('53m', '0m'))).toEqual({ authenticated: false })
  expect(() => parseWhoami(who + '\nEmail: other@example.org')).toThrow()
  const usage =
    banner +
    'Usage rate: 1.32/hr\n\nCurrent balance: -3.33 compute units\nOther: 0\nActive assignments: 1\n'
  expect(parseUsage(usage)).toEqual({ balance: -3.33, rate: 1.32, assignments: 1 })
  expect(() => parseUsage(usage + 'Usage rate: unknown')).toThrow()
  expect(() => parseUsage(usage.replace('1.32', 'nan'))).toThrow()
})
it('requires positive evidence for empty sessions, tolerates headers, and verifies exact stop errors', () => {
  const header =
    banner + 'Active sessions:\n[Name] Endpoint | Hardware | Shape | Variant | Status\n-----\n'
  const row = '  [?] ep-1 | Hardware: L4 | Shape: default | Variant: GPU\n'
  expect(parseSessions(header + row + banner)).toMatchObject([{ endpoint: 'ep-1', orphan: true }])
  expect(parseSessions(banner + '[colab] No active sessions found on server.')).toEqual([])
  for (const raw of [
    header,
    header + row + row,
    header + row + '[?] unknown',
    header + row + 'No active sessions',
  ])
    expect(() => parseSessions(raw)).toThrow()
  expect(missingSession(banner + "[colab] Session 'a.b' not found.", 'a.b')).toBe(true)
  for (const text of [
    "Session 'axb' not found.",
    "Session 'a.b' not found.\nnetwork error",
    'Session store not found',
  ])
    expect(missingSession(text, 'a.b')).toBe(false)
})
