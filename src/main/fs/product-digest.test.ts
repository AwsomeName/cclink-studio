import { describe, it, expect } from 'vitest'
import { designDigest, mockupDigest, fingerprint } from './product-digest'
import { evaluatePage } from './product-deliverables'

describe('设计摘要', () => {
  it.each([
    '<p>中文</p>',
    '<input placeholder="中文">',
    '<style>a{content:"中文"}</style>',
    '<script>let x="中文"</script>',
  ])('仅 v2 区分文案 %s', (html) => {
    const changed = html.replace('中文', '登录')
    expect(mockupDigest(changed, 1)).toBe(mockupDigest(html))
    expect(mockupDigest(changed, 2)).not.toBe(mockupDigest(html, 2))
  })
  it('规格忽略键顺序，决策仅关联指定页面，未分配的决策覆盖整个功能', () => {
    const node = { asks: ['全局', 'A', 'B'], askLinks: { a: [1], b: [2] } }
    const digest = (answers: Record<string, string>, spec = { x: 1, y: 2 }) =>
      designDigest('<p>登录</p>', spec, 'a', node, answers)
    expect(digest({ 2: '否' }, { y: 2, x: 1 })).toBe(digest({}))
    expect(digest({ 0: '否' })).not.toBe(digest({}))
    expect(digest({ 1: '否' })).not.toBe(digest({}))
    expect(digest({}, { x: 2, y: 2 })).not.toBe(digest({}))
  })
  it.each([undefined, 1])('无版本与显式 v1 的画面和场景保留开发基线 %s', (digestVersion) => {
    for (const scene of [true, false]) {
      const spec = { id: 'a' },
        html = '<p>更新</p>'
      const digest = scene ? fingerprint(spec) : mockupDigest('<p>登录</p>')
      const page = evaluatePage(
        'a',
        { scene, spec, raw: 'id: a', html: scene ? null : html, title: 'a', hasB: false },
        {},
        { screens: { a: { digest, digestVersion } } },
        { jobId: 'j', job: { status: '已完成', digestVersion }, baseline: digest },
      )
      expect(page).toMatchObject({ confirmed: true, status: '已完成', version: 1 })
    }
  })
})
