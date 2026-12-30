import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { accountScope, VoiceBarStateStore } from './voice-bar-state-store'

it('keeps private, independent positions and preserves future fields across atomic replacement', ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-bar-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'voice-bar-state.json')
  const first = accountScope('abc')
  expect(first).toBe('u-ba7816bf8f01cfea')
  expect(accountScope()).toBe('local')
  writeFileSync(
    file,
    JSON.stringify({
      schemaVersion: 1,
      future: 1,
      accounts: { local: { extra: 42, position: { mode: 'anchored', color: 'blue' } } },
    }),
  )
  const store = new VoiceBarStateStore(dir)
  const free = { mode: 'free', xRatio: 0.7, yRatio: 0.1 } as const
  store.save('local', free)
  expect(store.read(first)).toEqual({ mode: 'anchored' })
  store.save(first, { ...free, yRatio: 0.5 })
  const restart = new VoiceBarStateStore(dir)
  expect(restart.read(accountScope('different'))).toEqual({ mode: 'anchored' })
  expect(restart.read(first)).toEqual({ ...free, yRatio: 0.5 })
  expect(restart.read('local')).toEqual({ ...free, color: 'blue' })
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
    future: 1,
    accounts: { local: { extra: 42 } },
  })
  expect(readdirSync(dir)).toHaveLength(1)
  writeFileSync(file, '{broken')
  const restored = new VoiceBarStateStore(dir)
  expect(restored.read('local')).toEqual({ mode: 'anchored' })
  restored.save('local', free)
  const backup = readdirSync(dir).find((name) => name.includes('.corrupt-'))!
  expect(readFileSync(join(dir, backup), 'utf8')).toBe('{broken')
})
