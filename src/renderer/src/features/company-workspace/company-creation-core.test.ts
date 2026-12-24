import { describe, expect, it } from 'vitest'
import {
  PLATFORM_SPECS,
  autoFillPlatform,
  buildFinalMarkdown,
  generateCandidates,
  markdownRelativePath,
  nextVersion,
  splitPoints,
  uniqueName,
  validatePlatform,
} from './company-creation-core'

describe('company creation core', () => {
  it('generates distinct candidates only from input', () => {
    expect(generateCandidates({ title: '', points: [], source: '' })).toEqual([])
    const c = generateCandidates({ title: 'T', points: ['甲', '乙'], source: '' })
    expect(c).toHaveLength(3)
    expect(new Set(c.map((x) => x.body)).size).toBe(3)
  })
  it('splits points', () => {
    expect(splitPoints('- a\n2. b\n\n')).toEqual(['a', 'b'])
  })
  it('validates and fills platform fields', () => {
    const csdn = PLATFORM_SPECS[0]
    const fields = { title: '标题', summary: '', tags: ['x'] }
    expect(validatePlatform(csdn, fields, '正文').map((i) => i.message)).toContain('缺少摘要')
    const filled = autoFillPlatform(csdn, fields, '# h\n正文内容')
    expect(filled.summary).toBe('正文内容')
    expect(validatePlatform(csdn, filled, '正文')).toEqual([])
    const xhs = PLATFORM_SPECS[2]
    expect(
      autoFillPlatform(xhs, { title: 'a'.repeat(30), summary: '', tags: [] }, 'b').title,
    ).toHaveLength(20)
  })
  it('versions never overwrite', () => {
    expect(nextVersion('a', [])).toBe(1)
    expect(nextVersion('a', ['a-v1.md', 'a-v3.md', 'b-v9.md'])).toBe(4)
    expect(uniqueName('card', 'svg', ['card.svg'])).toBe('card-2.svg')
  })
  it('builds escaped relative image paths', () => {
    expect(markdownRelativePath('/w/运营/定稿', '/w/运营/素材/图卡.assets/a b(1).png')).toBe(
      '../' +
        encodeURIComponent('素材') +
        '/' +
        encodeURIComponent('图卡.assets') +
        '/a%20b%281%29.png',
    )
    expect(markdownRelativePath('/w/运营/定稿', '/w/x.png')).toBe('../../x.png')
  })
  it('builds markdown with front matter', () => {
    const md = buildFinalMarkdown({
      title: 'T',
      body: '正文',
      version: 2,
      platforms: [{ spec: PLATFORM_SPECS[1], fields: { title: 'T', summary: '', tags: ['k'] } }],
    })
    expect(md.startsWith('---\n')).toBe(true)
    expect(md).toContain('version: 2')
    expect(md.endsWith('正文\n')).toBe(true)
  })
})
