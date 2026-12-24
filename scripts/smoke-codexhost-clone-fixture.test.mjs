import assert from 'node:assert/strict'
import { test } from 'node:test'
import native from './smoke-codexhost-clone-fixture.cjs'

for (const timing of ['before', 'during']) {
  test(`cancelling ${timing} terminal creation never attaches a socket`, async (t) => {
    const root = '/private/tmp/host-native-fixture'
    const controller = new AbortController()
    const calls = []
    if (timing === 'before') controller.abort()
    t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
      const { method, payload } = JSON.parse(body)
      calls.push(method)
      if (method === 'terminal/create') controller.abort()
      const value = { cwd: root + '/parent', id: payload.args.request?.id, state: 'running' }
      return { json: async () => ({ result: { ok: true, value } }) }
    })
    await assert.rejects(
      native.run({
        root,
        origin: 'http://127.0.0.1:1',
        sessionId: 'draft-fixture',
        token: 'fixture',
        src: 'https://127.0.0.1:1/fixture.git',
        mode: 'picker',
        marker: '0'.repeat(64),
        signal: controller.signal,
      }),
      { name: 'AbortError' },
    )
    assert.deepEqual(calls, timing === 'before' ? [] : ['terminal/create', 'terminal/close'])
  })
}
