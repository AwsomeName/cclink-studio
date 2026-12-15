import { it, expect } from 'vitest'
import { realpath, mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { conversationEvidence, gather, parseMemory } from './workspace-memory-evidence'
it('only takes visible final replies of finished sessions', () => {
  const answer = '本次已经完成电路板的走线检查，还需要测量各个接口。'
  const row = {
    messages: [
      {
        role: 'assistant',
        timestamp: 1,
        content: [
          { type: 'thinking', thinking: 'hidden' },
          { type: 'text', text: answer },
        ],
      },
    ],
  }
  const result = conversationEvidence(
    {
      conversations: {
        one: row,
        two: row,
        three: { messages: [{ role: 'user', content: 'secret' }] },
      },
    },
    (id) => id === 'two',
  )
  expect(result.map((r) => r[1])).toEqual([answer])
})
it('drops invalid references, invented resources and Git claims of acceptance', () => {
  const item = { area: 'progress', text: '改动已提交', ref: 0, quote: '增加导出' }
  const result = parseMemory(
    JSON.stringify([
      item,
      { ...item, ref: 3 },
      { ...item, quote: '无此证据' },
      { ...item, text: '真人验收通过' },
      { ...item, area: 'resources', text: '地址 | https://example.org' },
    ]),
    [['Git abc', '增加导出']],
  )
  expect(result).toEqual([{ area: 'progress', text: item.text, source: 'Git abc · 增加导出' }])
})
it('does not follow symlinks or include credentials in project evidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-evidence-'))
  try {
    await writeFile(join(dir, 'README.md'), '普通说明\npassword=secret-value')
    await writeFile(join(dir, '.env'), 'do-not-read')
    await symlink(join(dir, '.env'), join(dir, 'TODO.md'))
    const text = JSON.stringify(await gather(await realpath(dir), [['工作', 'token=secret-value']]))
    expect(text).toContain('普通说明')
    expect(text).not.toMatch(/secret-value|do-not-read|\.env|TODO/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
