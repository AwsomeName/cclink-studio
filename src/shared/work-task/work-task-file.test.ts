import { describe, expect, it } from 'vitest'
import {
  appendWorkTaskRecord,
  canTransitionWorkTask,
  newWorkTaskBody,
  parseWorkTaskFile,
  replaceWorkTaskGoal,
  serializeWorkTask,
  workTaskFileName,
  type WorkTaskProperties,
} from './work-task-file'

const ID = '2c1e7f4a-1b2c-4d3e-8f90-123456789abc'
const base: WorkTaskProperties = {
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

describe('work task file', () => {
  it('round-trips properties, goal and records', () => {
    const text = serializeWorkTask(base, newWorkTaskBody('把需求说明整理成三段。'))
    expect(text.startsWith('---\ncclink: work/1\nid: ' + ID)).toBe(true)
    const parsed = parseWorkTaskFile(text)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.document.properties).toEqual(base)
    expect(parsed.document.goal).toBe('把需求说明整理成三段。')
    expect(parsed.document.records).toEqual([])
    expect(
      parseWorkTaskFile(serializeWorkTask(parsed.document.properties, parsed.document.body)),
    ).toEqual(parsed)
  })

  it('appends records only inside the 记录 section and keeps the rest verbatim', () => {
    let body = newWorkTaskBody('目标')
    body += '\n## 我自己加的笔记\n\n别动这里。\n'
    body = appendWorkTaskRecord(body, '2026-11-30 16:20 开始')
    body = appendWorkTaskRecord(body, '2026-11-30 16:24 等你确认\n（多行会被压成一行）')
    const parsed = parseWorkTaskFile(serializeWorkTask(base, body))
    expect(parsed.ok && parsed.document.records.map((r) => r.text)).toEqual([
      '2026-11-30 16:20 开始',
      '2026-11-30 16:24 等你确认 （多行会被压成一行）',
    ])
    expect(body).toContain('## 我自己加的笔记\n\n别动这里。')
    expect(body.indexOf('16:24')).toBeLessThan(body.indexOf('## 我自己加的笔记'))
  })

  it('creates the 记录 section when a user deleted it', () => {
    const body = appendWorkTaskRecord('\n## 要做什么\n\n目标\n', '开始')
    expect(body).toContain('## 记录')
    expect(body.trimEnd().endsWith('- 开始')).toBe(true)
  })

  it('replaces only the goal text', () => {
    const body = replaceWorkTaskGoal(
      appendWorkTaskRecord(newWorkTaskBody('旧'), '开始'),
      '新的目标',
    )
    const parsed = parseWorkTaskFile(serializeWorkTask(base, body))
    expect(parsed.ok && parsed.document.goal).toBe('新的目标')
    expect(parsed.ok && parsed.document.records).toEqual([{ text: '开始' }])
  })

  it('reports broken YAML and invalid properties with a line number instead of throwing', () => {
    const broken = parseWorkTaskFile('---\ncclink: work/1\nresources: [\n---\n')
    expect(broken).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('属性区格式错误') },
    })

    const text = serializeWorkTask(base, newWorkTaskBody('x')).replace(
      'status: draft',
      'status: finished',
    )
    const invalid = parseWorkTaskFile(text)
    expect(invalid).toMatchObject({
      ok: false,
      error: { line: 5, message: expect.stringContaining('status') },
    })

    expect(parseWorkTaskFile('# 普通 Markdown\n')).toMatchObject({ ok: false, error: { line: 1 } })
  })

  it('rejects resource paths that leave the project or repeat', () => {
    for (const path of ['../外面.md', '/etc/passwd', 'a\\b.md', 'C:/x.md', './a.md']) {
      const text = serializeWorkTask.bind(null, { ...base, resources: [{ path, access: 'write' }] })
      expect(text).toThrow()
    }
    expect(() =>
      serializeWorkTask(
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

  it('allows only forward status transitions and closes done/dropped', () => {
    expect(canTransitionWorkTask('draft', 'running')).toBe(true)
    expect(canTransitionWorkTask('running', 'waiting')).toBe(true)
    expect(canTransitionWorkTask('waiting', 'running')).toBe(true)
    expect(canTransitionWorkTask('waiting', 'done')).toBe(true)
    expect(canTransitionWorkTask('draft', 'done')).toBe(false)
    expect(canTransitionWorkTask('done', 'running')).toBe(false)
    expect(canTransitionWorkTask('dropped', 'running')).toBe(false)
  })

  it('tolerates a Markdown resource comment saved in front of the properties', () => {
    const text = serializeWorkTask(base, newWorkTaskBody('x'))
    const saved = `<!-- cclink-document: {"version":1,"resources":"a.assets/manifest.json"} -->\n\n${text}`
    expect(parseWorkTaskFile(saved).ok).toBe(true)
  })

  it('derives safe file names from titles', () => {
    expect(workTaskFileName('底座右边加宽 5 mm')).toBe('底座右边加宽 5 mm.work.md')
    expect(workTaskFileName('a/b:c*?')).toBe('a b c.work.md')
    expect(workTaskFileName('  ..  ')).toBe('新短工作.work.md')
  })
})
