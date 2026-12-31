import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { homePatchCommand } from './studio-home-command'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
it.skipIf(process.platform === 'win32').each([
  ['- [ ] 一\n- 二\n', '- [x] 一\n- 二\n'],
  ['a\r\nb', 'a\r\n\' $HOME $(echo 1) `echo 2` \\ " ! 🚢\r\nb'],
  ['🚢🚀\n', '🚢🚁\n'],
  ['aaaa', 'aa'],
  ['aa', 'aaaa'],
])('writes the exact text through a real shell, once', (before, after) => {
  const root = mkdtempSync(join(tmpdir(), 'studio-home-patch-'))
  const file = join(root, 'STUDIO_HOME.md')
  const run = () =>
    execFileSync('/bin/sh', ['-c', homePatchCommand(before, after, hash(before))], {
      cwd: root,
      stdio: 'pipe',
    })
  try {
    for (const bom of ['', '\uFEFF']) {
      writeFileSync(file, bom + before)
      run()
      expect(readFileSync(file, 'utf8')).toBe(bom + after)
      // Repeating it, or a change made elsewhere, must not write again.
      expect(run).toThrow('nothing written')
      expect(readFileSync(file, 'utf8')).toBe(bom + after)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
