import { it, expect } from 'vitest'
import { writeFile, stat } from 'node:fs/promises'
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
