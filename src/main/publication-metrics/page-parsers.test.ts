import { describe, expect, it } from 'vitest'
import {
  interpretSnapshot,
  isSameWork,
  parseCountText,
  publicationArticleId,
  sanitizePageSnapshot,
  stableCommentId,
  type PageSnapshot,
} from './page-parsers'

const snap = (over: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://blog.csdn.net/u/article/details/123',
  title: '文章标题',
  text: '',
  hasArticle: true,
  fields: {},
  data: {},
  comments: [],
  ...over,
})

describe('parseCountText', () => {
  it('reads exact counts with thousands separators', () => {
    expect(parseCountText('1,234')).toEqual({ value: 1234, approximate: false })
    expect(parseCountText('阅读量 56')).toEqual({ value: 56, approximate: false })
    expect(parseCountText('评论 0')).toEqual({ value: 0, approximate: false })
    expect(parseCountText('12 条评论')).toEqual({ value: 12, approximate: false })
  })

  it('marks abbreviated or plus values as approximate', () => {
    expect(parseCountText('1.2万')).toEqual({ value: 12000, approximate: true })
    expect(parseCountText('赞同 1.2 万')).toEqual({ value: 12000, approximate: true })
    expect(parseCountText('10w+')).toEqual({ value: 100000, approximate: true })
    expect(parseCountText('阅读量1.2w')).toEqual({ value: 12000, approximate: true })
    expect(parseCountText('3.4k')).toEqual({ value: 3400, approximate: true })
    expect(parseCountText('999+')).toEqual({ value: 999, approximate: true })
    expect(parseCountText('2亿')).toEqual({ value: 200000000, approximate: true })
  })

  it('never turns missing numbers into zero', () => {
    expect(parseCountText('点赞')).toBeNull()
    expect(parseCountText('赞同')).toBeNull()
    expect(parseCountText('')).toBeNull()
    expect(parseCountText('1.5')).toBeNull()
  })

  it('does not treat words starting with w/k as units', () => {
    expect(parseCountText('3 weeks')).toEqual({ value: 3, approximate: false })
  })
})

describe('interpretSnapshot', () => {
  it('reads complete CSDN metrics and comments', () => {
    const verdict = interpretSnapshot(
      'csdn',
      snap({
        fields: {
          views: ['阅读量1,234'],
          likes: ['点赞', '12'],
          favorites: ['34'],
          comments: ['5'],
        },
        comments: [
          { id: '987', author: '甲', text: '写得好' },
          { id: '987', author: '甲', text: '写得好' },
          { id: '', author: '乙', text: '<b>不是 HTML</b>' },
        ],
      }),
    )
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.status).toBe('complete')
    expect(verdict.reading.metrics.views).toEqual({ value: 1234, approximate: false })
    expect(verdict.reading.metrics.likes).toEqual({ value: 12, approximate: false })
    expect(verdict.reading.comments).toHaveLength(2)
    expect(verdict.reading.comments[0].commentId).toBe('page:csdn:987')
    expect(verdict.reading.comments[1].text).toBe('<b>不是 HTML</b>')
  })

  it('records unread metrics as null and reports partial', () => {
    const verdict = interpretSnapshot('juejin', snap({ fields: { likes: ['8'], views: ['阅读'] } }))
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.status).toBe('partial')
    expect(verdict.reading.metrics.views).toBeNull()
    expect(verdict.reading.metrics.favorites).toBeNull()
    expect(verdict.reading.missing).toEqual(['views', 'favorites', 'comments'])
  })

  it('prefers exact embedded Zhihu data and does not count hidden views as missing', () => {
    const verdict = interpretSnapshot(
      'zhihu',
      snap({
        url: 'https://zhuanlan.zhihu.com/p/1',
        data: { voteupCount: 12345, commentCount: 6, favlistsCount: 7 },
        fields: { likes: ['赞同 1.2 万'] },
      }),
    )
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.metrics.likes).toEqual({ value: 12345, approximate: false })
    expect(verdict.reading.notShown).toEqual(['views'])
    expect(verdict.reading.missing).toEqual([])
    expect(verdict.reading.status).toBe('complete')
  })

  it('fails on login, verification, 404 and unknown pages without data', () => {
    const fail = (over: Partial<PageSnapshot>) => interpretSnapshot('csdn', snap(over))
    expect(fail({ hasArticle: false, text: '扫码登录 密码登录' })).toMatchObject({
      kind: 'failed',
      code: 'LOGIN_REQUIRED',
      retryable: false,
    })
    expect(
      fail({ hasArticle: false, url: 'https://passport.csdn.net/login?code=1', text: '' }),
    ).toMatchObject({ code: 'LOGIN_REQUIRED' })
    expect(fail({ hasArticle: false, text: '请完成安全验证' })).toMatchObject({
      code: 'VERIFICATION_REQUIRED',
      retryable: true,
    })
    expect(fail({ hasArticle: false, title: '404 页面不存在' })).toMatchObject({
      code: 'NOT_FOUND',
      retryable: false,
    })
    expect(fail({ hasArticle: false, text: '随便什么' })).toMatchObject({ code: 'UNRECOGNIZED' })
    expect(fail({ hasArticle: true, fields: { likes: ['点赞'] } })).toMatchObject({
      code: 'UNRECOGNIZED',
    })
  })

  it('keeps CSDN "登录后复制" inside a recognized article from failing the read', () => {
    const verdict = interpretSnapshot(
      'csdn',
      snap({ text: '代码 登录后复制', fields: { views: ['10'] } }),
    )
    expect(verdict.kind).toBe('read')
  })
})

describe('snapshot hygiene and identity', () => {
  it('bounds untrusted page output and drops non-strings', () => {
    const out = sanitizePageSnapshot({
      url: 'https://juejin.cn/post/1',
      title: 7,
      hasArticle: 'yes',
      fields: { views: ['x'.repeat(500), 5, '12'], bogus: ['1'] },
      data: { voteupCount: 3, bad: -1, float: 1.5, 'no-dash': 2 },
      comments: Array.from({ length: 80 }, (_, i) => ({ id: String(i), text: 'c' + i })),
    })
    expect(out?.title).toBe('')
    expect(out?.hasArticle).toBe(false)
    expect(out?.fields.views?.[0]).toHaveLength(120)
    expect(out?.fields.views).toHaveLength(2)
    expect(out?.data).toEqual({ voteupCount: 3 })
    expect(out?.comments).toHaveLength(50)
    expect(sanitizePageSnapshot(null)).toBeNull()
    expect(sanitizePageSnapshot({ url: '' })).toBeNull()
  })

  it('derives stable ids when a comment has no platform id', () => {
    const a = stableCommentId('juejin', '', '甲', '好')
    expect(a).toBe(stableCommentId('juejin', 'not a valid id!', '甲', '好'))
    expect(a).not.toBe(stableCommentId('juejin', '', '甲', '好吗'))
    expect(a.startsWith('page:juejin:h')).toBe(true)
  })

  it('matches the same work by platform article id only', () => {
    expect(publicationArticleId('https://blog.csdn.net/u/article/details/42', 'csdn')).toBe('42')
    expect(publicationArticleId('http://blog.csdn.net/u/article/details/42', 'csdn')).toBeNull()
    expect(
      isSameWork('https://zhuanlan.zhihu.com/p/9?utm=1', 'https://zhuanlan.zhihu.com/p/9', 'zhihu'),
    ).toBe(true)
    expect(isSameWork('https://juejin.cn/post/2', 'https://juejin.cn/post/1', 'juejin')).toBe(false)
    expect(
      isSameWork('https://www.zhihu.com/signin', 'https://zhuanlan.zhihu.com/p/9', 'zhihu'),
    ).toBe(false)
  })
})
