import { describe, expect, it } from 'vitest'
import {
  articlePlatformForOrigin,
  draftLabel,
  isMarkdownPath,
  isPhoneDelivery,
  isVerifiedPublication,
  joinWorkspacePath,
  readFinalDraftFields,
  webPublishBlockedReason,
} from './company-promote-model'
import { PLATFORM_SPECS, buildFinalMarkdown } from './company-creation-core'
import { createArticlePublishingPrefillTab } from '../article-publishing/article-publishing-tab'

type Pub = Parameters<typeof isPhoneDelivery>[0]
const pub = (fields: Partial<Pub>): Pub =>
  ({ id: 'a', title: 't', status: 'draft', ...fields }) as Pub

describe('company promote model', () => {
  it('matches account origins to the same publishers as the publishing tab', () => {
    expect(articlePlatformForOrigin('https://blog.csdn.net')).toBe('csdn')
    expect(articlePlatformForOrigin('https://www.zhihu.com')).toBe('zhihu')
    expect(articlePlatformForOrigin('https://mp.toutiao.com')).toBe('toutiao')
    expect(articlePlatformForOrigin('https://example.com')).toBeNull()
    expect(articlePlatformForOrigin('not a url')).toBeNull()
  })

  it('only counts platform-verified web publications as works', () => {
    expect(isVerifiedPublication(pub({ status: 'published', url: 'https://x/1' }))).toBe(true)
    expect(isVerifiedPublication(pub({ status: 'published' }))).toBe(false)
    expect(isVerifiedPublication(pub({ status: 'waiting-human', url: 'https://x/1' }))).toBe(false)
    const phone = pub({
      status: 'published',
      url: 'https://x/1',
      phoneDelivery: { serial: 's', markdownPath: '/w/a.md', stage: '待人工' },
    })
    expect(isVerifiedPublication(phone)).toBe(false)
    expect(isPhoneDelivery(phone)).toBe(true)
    expect(isPhoneDelivery(pub({ title: '手机投递 · a' }))).toBe(false)
  })

  it('blocks xiaohongshu and unknown sites on web', () => {
    expect(webPublishBlockedReason('xiaohongshu')).toContain('手机')
    expect(webPublishBlockedReason(null)).not.toBeNull()
    expect(webPublishBlockedReason('csdn')).toBeNull()
  })

  it('reads only supported front-matter fields per platform', () => {
    const md = buildFinalMarkdown({
      title: 'T',
      body: '正文',
      version: 2,
      platforms: [
        { spec: PLATFORM_SPECS[0], fields: { title: 'C "t"', summary: 'S', tags: ['a', 'b'] } },
        { spec: PLATFORM_SPECS[1], fields: { title: 'Z', summary: '', tags: ['z'] } },
      ],
    })
    expect(readFinalDraftFields(md, 'csdn')).toEqual({
      title: 'C "t"',
      summary: 'S',
      tags: ['a', 'b'],
    })
    expect(readFinalDraftFields(md, 'zhihu')).toEqual({ title: 'Z' })
    expect(readFinalDraftFields(md, 'juejin')).toEqual({})
    expect(readFinalDraftFields('# no yaml', 'csdn')).toEqual({})
  })

  it('handles draft paths', () => {
    expect(isMarkdownPath('a/b.MD')).toBe(true)
    expect(isMarkdownPath('a/b.txt')).toBe(false)
    expect(joinWorkspacePath('/w/', '运营/定稿')).toBe('/w/运营/定稿')
    expect(draftLabel('/w/运营/定稿/v1.md', '/w')).toBe('运营/定稿/v1.md')
    expect(draftLabel('/x/v1.md', '/w')).toBe('v1.md')
  })

  it('builds a prefilled new publishing tab without an affair', () => {
    const tab = createArticlePublishingPrefillTab({ kind: 'local', path: '/w' } as never, {
      markdownPath: '/w/运营/定稿/v1.md',
      platform: 'csdn',
      accountId: 'acc',
    })
    expect(tab.articlePublishing.affairId).toBeNull()
    expect(tab.articlePublishing.prefill?.accountId).toBe('acc')
    expect(tab.title).toBe('发布 · v1.md')
  })
})
