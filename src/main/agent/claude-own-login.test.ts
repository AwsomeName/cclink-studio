import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { detectLocalClaudeForOwnLogin } from './claude-code-detector'

it('selects the highest verified executable desktop version', async () => {
  const home = await mkdtemp(join(tmpdir(), 'claude-desktop-'))
  const root = join(home, 'Library/Application Support/Claude/claude-code')
  try {
    for (const version of ['2.1.9', '2.1.335', '2.1.340']) {
      const dir = join(root, version, 'hash')
      const bin = join(dir, 'claude.app/Contents/MacOS')
      await mkdir(bin, { recursive: true })
      await writeFile(join(bin, 'claude'), '', { mode: 0o700 })
      if (version !== '2.1.340') await writeFile(join(dir, '.verified'), '')
    }
    const status = await detectLocalClaudeForOwnLogin({
      home,
      knownPaths: [],
      shellLookup: async () => null,
    })
    expect(status.path).toBe(join(root, '2.1.335/hash/claude.app/Contents/MacOS/claude'))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
