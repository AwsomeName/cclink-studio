import { it, expect } from 'vitest'
import { kaggleRun, kagglePrivate, kaggleRequest } from './kaggle-compute'
const input = { gpu: 'CPU', minutes: 60, script: 'train.py', output: 'out' }
it('accepts only private bridge flags and no public API overrides', () => {
  expect(kagglePrivate.safeParse({ is_private: false, public: false }).success).toBe(false)
  expect(kagglePrivate.safeParse({ is_private: true, public: true }).success).toBe(false)
  for (const extra of [
    { public: false },
    { token: 'x' },
    { is_private: true },
    { minutes: 0 },
    { minutes: 721 },
    { minutes: 1.5 },
    { minutes: undefined },
    { uploads: Array(64).fill('x') },
    { dataset: 'a/../b' },
  ])
    expect(kaggleRun.safeParse({ ...input, ...extra }).success).toBe(false)
  expect(kaggleRequest.safeParse({ action: 'cancel' }).success).toBe(false)
  expect(kaggleRun.parse(input)).toEqual(input)
})
it.each([
  '.env',
  '.env.prod',
  'a/.git/config',
  'a/.ssh/key',
  '.kaggle/x',
  'kaggle.json',
  'ACCESS_TOKEN',
  'dir/Access_Token.txt',
  'access_token-old',
  'fooCredentialsBar',
  'NoSecret.txt',
  'x.pem',
  'x.key',
  'x.p12',
  'x.pfx',
  'x.kdbx',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  '../x',
  '/tmp/x',
  'a//b',
  '%2e%2e/a',
  'C:\\a',
])('rejects %s', (path) =>
  expect(kaggleRun.safeParse({ ...input, uploads: [path] }).success).toBe(false),
)
