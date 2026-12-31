import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { checkPreviousHome, hasV2Header, parseProjectHome, projectLink } from './project-home-v2'

const raw = readFileSync('docs/design/studio-home-v2-2026-12-21/STUDIO_HOME.md', 'utf8')
describe('project homepage v2', () => {
  it('keeps the five phases and original proof, separating risk, testing and shipment', () => {
    const d = parseProjectHome(raw.replaceAll('\n', '\r\n'))
    expect(d.work).toHaveLength(19)
    expect(d.work.filter((w) => w.risk)).toHaveLength(4)
    expect(d.work.filter((w) => w.status === 'verified').map((w) => w.id)).toEqual([
      'HOME',
      'LOCATE',
      'REL',
    ])
    expect(d.plans.map((p) => p.jobs.length)).toEqual([3, 3, 3, 3, 3])
    expect(d.plans[3].acceptance).toContain('漏选坐标表')
    expect(d.releases.at(-1)?.version).toBe('0.3.27')
    expect(d.pins).toContain('S11')
    expect(d.warnings).toEqual([])
  })
  it('rejects stale reports, switched repositories and tables that would silently disappear', () => {
    const next = parseProjectHome(raw)
    const repo = next.meta.repo!
    expect(() => checkPreviousHome(raw, next, repo)).not.toThrow()
    expect(() => checkPreviousHome(raw, next, 'team/other')).toThrow('登记')
    const newer = raw.replace('updated: ' + next.meta.updated, 'updated: 2027-03-10')
    expect(() => checkPreviousHome(newer, next, repo)).toThrow('较新')
    expect(() => parseProjectHome(raw.replace('### 测试', ''))).toThrow('三级标题')
    expect(() => parseProjectHome(raw.replace('| ID | 工作项 |', '| ID 工作项 |'))).toThrow('表头')
  })
  it('drops a stale pass when later evidence changes or is missing', () => {
    const d = parseProjectHome(raw.replace('| HOME | 通过', '| HOME | 未通过'))
    expect(d.work.find((w) => w.id === 'HOME')).toMatchObject({ status: 'unknown', risk: true })
    expect(d.tests.filter((t) => t.item === 'S11').at(-1)?.result).toBe('partial')
    const missing = parseProjectHome(raw, new Set())
    expect(missing.work.filter((w) => w.status === 'verified')).toEqual([])
    expect(missing.warnings.length).toBeGreaterThan(0)
  })
  it('handles minimal standalone projects, old documents and malformed references', () => {
    expect(hasV2Header('# Example')).toBe(false)
    expect(hasV2Header(raw)).toBe(true)
    expect(
      parseProjectHome(
        '---\nschema: studio-home/v2\nproject: demo\nupdated: 2026-12-20\n---\n# Demo\n\nExample',
      ).work,
    ).toEqual([])
    for (const [from, to] of [
      ['S01 | 超大', 'S02 | 超大'],
      ['S01 S09', 'MISSING S09'],
      ['2027-02-26', '2027-02-29'],
      ['证据核对\n', '证据核对 · 当前\n'],
      ['studio-home/v2', 'studio-home/v3'],
    ]) {
      expect(() => parseProjectHome(raw.replace(from, to))).toThrow()
    }
    for (const target of [
      '../secret',
      'file:///etc/hosts',
      '//host',
      'https://user:pass@host/',
      'javascript:run',
      './%2e%2e/test',
      '.git/config',
    ]) {
      expect(projectLink('[bad](' + target + ')')).toBeUndefined()
    }
  })
})

it('reads checkboxes only in plans without changing verification or risk', () => {
  const before = parseProjectHome(raw)
  const first = before.plans[0].jobs[0]
  const lines = raw.split('\n')
  lines.splice(
    first.line - 1,
    1,
    ...['[x] a', '[X] b', '[ ] c', 'd', '[x]无空格', '[链接](a.md)'].map((v) => '  - ' + v),
  )
  const after = parseProjectHome(lines.join('\n'))
  expect(after.plans[0].jobs.slice(0, 6)).toEqual(
    ['a', 'b', 'c', 'd', '[x]无空格', '[链接](a.md)'].map((text, i) => ({
      text,
      done: i < 2,
      line: first.line + i,
    })),
  )
  expect(after.work).toEqual(before.work)
  expect(after.plans.map((p) => p.current)).toEqual(before.plans.map((p) => p.current))
})
