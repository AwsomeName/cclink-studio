import { expect, it } from 'vitest'
import { repository, parseServiceLock } from './service-package'
it.each([
  'git@github.com:Example/App.git',
  'https://github.com/example/app',
  'ssh://git@github.com/example/app.git',
  'https://github.com/EXAMPLE/app.git/',
])('recognizes a repository at %s', (url) => {
  expect(repository(url)).toBe('example/app')
})
it.each([
  'https://github.com.evil.invalid/example/app',
  'https://github.com@example.com/example/app',
  'https://github.com/example/app?ref=v1',
  'https://github.com/example/app/../app',
  'https://github.com/example/app.git\nhttps://github.com/example/app.git',
])('rejects ambiguous origin %s', (url) => {
  expect(repository(url)).toBeUndefined()
})
it('rejects a repository-supplied signature', () => {
  expect(() =>
    parseServiceLock(
      JSON.stringify({ manifest: '{}', signature: Buffer.alloc(64).toString('base64') }),
      '{}',
      'https://github.com/example/app',
    ),
  ).toThrow('服务包签名')
})
