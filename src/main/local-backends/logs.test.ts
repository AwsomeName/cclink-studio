import { it, expect } from 'vitest'
import { appendFile, writeFile, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { BackendLogs } from './logs'
import { fixture } from './fixture.test-support'
it('redacts synthetic fixture values, rotates files and limits agent output', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    config.envFiles = ['test.env.example', 'other.env.example']
    await writeFile(root + '/other.env.example', 'X=another-fixture')
    await writeFile(root + '/test.env.example', 'X=test-only-value')
    for (let i = 0; i < 6; i++) {
      const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
      await writeFile(
        stdoutPath,
        'password=pass-test token=test-token test-only-value another-fixture\n'.repeat(700),
      )
      await writeFile(stderrPath, i === 5 ? 'x'.repeat(21 * 1024 * 1024) + '\nerr\n' : '')
      await logs.collect(config.id)
      expect((await stat(stderrPath)).size).toBeLessThan(6 * 1024 * 1024)
    }
    const page = await logs.read(config, {})
    expect(page.runs).toHaveLength(5)
    expect(page.logs).toHaveLength(500)
    expect(JSON.stringify(page)).not.toMatch(/pass-test|test-token|test-only-value|another-fixture/)
    expect((await logs.read(config, {}, true)).logs.length).toBeLessThanOrEqual(200)
  } finally {
    await clean()
  }
})

it('keeps split characters, shows the final partial line and never repeats rotated lines', async () => {
  const { root, config, clean } = await fixture()
  try {
    const logs = new BackendLogs(root)
    config.envFiles = ['.env.example']
    await writeFile(root + '/.env.example', 'A="quoted-fixture" # note')
    const { stdoutPath, stderrPath } = await logs.create(config, randomUUID())
    await writeFile(stderrPath, '')
    const text = Buffer.from('订单完成 quoted-fixture\n')
    await writeFile(stdoutPath, text.subarray(0, 4))
    await logs.collect(config.id)
    await appendFile(stdoutPath, text.subarray(4))
    await logs.collect(config.id)
    const lines = async () => (await logs.read(config, {})).logs.map((l) => l.text)
    expect(await lines()).toEqual(['订单完成 [REDACTED]'])
    await writeFile(stdoutPath, ('y'.repeat(1023) + '\n').repeat(20 * 1024))
    await logs.collect(config.id)
    await appendFile(stdoutPath, 'after\n')
    await logs.collect(config.id)
    await appendFile(stdoutPath, 'fatal')
    await logs.collect(config.id, true)
    const all = await lines()
    expect(all.slice(-2)).toEqual(['after', 'fatal'])
    expect(all.filter((l) => l.startsWith('y')).length).toBeLessThanOrEqual(256)
  } finally {
    await clean()
  }
})
