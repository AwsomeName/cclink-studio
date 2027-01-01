import { describe, expect, it } from 'vitest'
import { parseHistoryFile, type HistoryProperties } from './history-file'

const ID = '2c1e7f4a-1b2c-4d3e-8f90-123456789abc'
const base: HistoryProperties = {
  cclink: 'work/1',
  id: ID,
  title: '整理需求说明',
  status: 'draft',
  mode: 'writing',
  resources: [
    { path: '需求说明.md', access: 'write' },
    { path: '参考/尺寸图.pdf', access: 'read' },
  ],
  requirements: [{ done_when: '整理成三段' }],
  on_finish: 'confirm-then-commit',
  created: '2026-11-30T16:20:00+08:00',
}

import { stringify } from 'yaml'
import { historyProperties } from './history-file'
const fixture = (props: HistoryProperties, body: string) =>
  '---\n' + stringify(historyProperties.parse(props)) + '---\n' + body
const markdown = (goal: string) => '## 要做什么\n' + goal
describe('work task file', () => {
  it('round-trips properties, goal and records', () => {
    const text = fixture(base, markdown('把需求说明整理成三段。'))

    const parsed = parseHistoryFile(text)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.document.properties).toEqual(base)
    expect(parsed.document.goal).toBe('把需求说明整理成三段。')
    expect(parsed.document.records).toEqual([])
    expect(parseHistoryFile(fixture(parsed.document.properties, parsed.document.body))).toEqual(
      parsed,
    )
  })

  it('reports broken YAML and invalid properties with a line number instead of throwing', () => {
    const broken = parseHistoryFile('---\ncclink: work/1\nresources: [\n---\n')
    expect(broken).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('属性区格式错误') },
    })

    const text = fixture(base, markdown('x')).replace('status: draft', 'status: finished')
    const invalid = parseHistoryFile(text)
    expect(invalid).toMatchObject({
      ok: false,
      error: { line: expect.any(Number), message: expect.stringContaining('status') },
    })

    expect(parseHistoryFile('# 普通 Markdown\n')).toMatchObject({ ok: false, error: { line: 1 } })
  })

  it('rejects resource paths that leave the project or repeat', () => {
    for (const path of ['../外面.md', '/etc/passwd', 'a\\b.md', 'C:/x.md', './a.md']) {
      const text = fixture.bind(null, { ...base, resources: [{ path, access: 'write' }] })
      expect(text).toThrow()
    }
    expect(() =>
      fixture(
        {
          ...base,
          resources: [
            { path: 'a.md', access: 'write' },
            { path: 'a.md', access: 'read' },
          ],
        },
        '',
      ),
    ).toThrow('同一个资源路径')
  })

  it('tolerates a Markdown resource comment saved in front of the properties', () => {
    const text = fixture(base, markdown('x'))
    const saved = `<!-- cclink-document: {"version":1,"resources":"a.assets/manifest.json"} -->\n\n${text}`
    expect(parseHistoryFile(saved).ok).toBe(true)
  })
})
