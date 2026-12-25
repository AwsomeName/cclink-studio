// @ts-expect-error jsdom 没有随包类型，这里只用来执行采集脚本
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { buildCollectScript } from './page-collect-script'
import { interpretSnapshot, sanitizePageSnapshot } from './page-parsers'

/** CSDN、掘金片段按 2026-12-25 真实公开页面结构精简；知乎和 CSDN 评论条目仍是手写结构。 */
function collect(html: string, url: string, platform: 'csdn' | 'zhihu' | 'juejin'): unknown {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  try {
    return dom.window.eval(buildCollectScript(platform))
  } finally {
    dom.window.close()
  }
}

const LONG = '这是一段足够长的正文内容，用来让采集脚本认出文章区域，确认不是空页面。'

describe('page collect script', () => {
  it('collects CSDN-like counts and comments', () => {
    const raw = collect(
      `<div id="content_views">${LONG}</div>
       <div class="simple-meta-row seo-meta-row">
         <span class="simple-meta-entry">原创</span>
         <span class="simple-meta-entry">2022-01-30 15:46:58</span>
         <span class="simple-meta-entry">于 2023-02-01 修改</span>
         <span class="simple-meta-entry">1.2w 阅读</span>
       </div>
       <span class="simple-recommend__item-views">3142</span>
       <div class="sidebar-item" id="sidebar-like"><span id="sidebar-likeCount"> 12 </span></div>
       <a class="sidebar-item go-side-comment"><span> 2 </span></a>
       <div class="sidebar-item" id="sidebar-collect"><span> 34 </span></div>
       <div class="comment-list-box">
         <div class="comment-list-item" data-commentid="11"><span class="name">甲</span><span class="new-comment">很有用 <img src=x onerror="alert(1)"></span></div>
         <div class="comment-list-item"><span class="name">乙</span><span class="new-comment">谢谢</span></div>
       </div>`,
      'https://blog.csdn.net/u/article/details/1',
      'csdn',
    )
    const snapshot = sanitizePageSnapshot(raw)!
    const verdict = interpretSnapshot('csdn', snapshot)
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.metrics).toEqual({
      views: { value: 12000, approximate: true },
      likes: { value: 12, approximate: false },
      favorites: { value: 34, approximate: false },
      comments: { value: 2, approximate: false },
    })
    expect(verdict.reading.comments.map((c) => c.text)).toEqual(['很有用', '谢谢'])
    expect(verdict.reading.comments[0].commentId).toBe('page:csdn:11')
  })

  it('reads Zhihu embedded data for the current article only', () => {
    const data = {
      initialState: {
        entities: {
          articles: {
            '77': { voteupCount: 321, commentCount: 4, favlistsCount: 9 },
            '78': { voteupCount: 1 },
          },
        },
      },
    }
    const raw = collect(
      `<div class="Post-RichText">${LONG}</div>
       <script id="js-initialData" type="text/json">${JSON.stringify(data)}</script>`,
      'https://zhuanlan.zhihu.com/p/77',
      'zhihu',
    )
    const verdict = interpretSnapshot('zhihu', sanitizePageSnapshot(raw)!)
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.metrics.likes).toEqual({ value: 321, approximate: false })
    expect(verdict.reading.metrics.views).toBeNull()
    expect(verdict.reading.status).toBe('complete')
  })

  const juejin = (ready: string) =>
    `<div class="author-info-block"><span class="views-count">27,941</span></div>
     <div class="article-content">${LONG}</div>
     <div class="article-suspended-panel ${ready}"><svg></svg>
       <div badge="1.1k" class="panel-btn with-badge"><svg class="sprite-icon icon-zan"></svg></div>
       <button badge="6" class="panel-btn downvote-btn with-badge"><svg class="sprite-icon icon-zan"></svg></button>
       <div badge="0" class="panel-btn with-badge"><svg class="sprite-icon icon-comment"></svg></div>
       <div badge="97" class="panel-btn with-badge"><svg class="sprite-icon icon-collect"></svg><div class="collect-popover">收藏成功</div></div>
     </div>
     <div id="comment-box"><div class="title">评论 159</div>
       <div class="comment-card comment-item" data-cid="77">
         <div class="comment-header"><a class="jj-link username"><span class="name"> 甲 </span></a></div>
         <div class="comment-content"><div class="content">受教了</div></div>
       </div>
     </div>`

  it('reads Juejin counts without mistaking downvotes or the stale comment badge', () => {
    const raw = collect(juejin('dynamic-data-ready'), 'https://juejin.cn/post/5', 'juejin')
    const verdict = interpretSnapshot('juejin', sanitizePageSnapshot(raw)!)
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.metrics).toEqual({
      views: { value: 27941, approximate: false },
      likes: { value: 1100, approximate: true },
      favorites: { value: 97, approximate: false },
      comments: { value: 159, approximate: false },
    })
    expect(verdict.reading.comments).toEqual([
      { commentId: 'page:juejin:77', author: '甲', text: '受教了' },
    ])
  })

  it('does not record the placeholder zero shown before Juejin comments load', () => {
    const loading = juejin('dynamic-data-ready').replace('评论 159', '评论 0')
    const bar = (count: string) =>
      `<div class="action-bar"><div class="action-left"><div class="action">201</div>
       <button class="action downvote-btn">6</button><div class="action">${count}</div></div></div>`
    const comments = (html: string) => {
      const raw = collect(html, 'https://juejin.cn/post/5', 'juejin')
      const verdict = interpretSnapshot('juejin', sanitizePageSnapshot(raw)!)
      return verdict.kind === 'read' ? verdict.reading.metrics.comments : verdict
    }
    expect(comments(loading + bar('162'))).toBeNull()
    expect(comments(loading + bar('评论'))).toEqual({ value: 0, approximate: false })
  })

  it('leaves Juejin likes and favorites unread until the panel data is ready', () => {
    const raw = collect(juejin(''), 'https://juejin.cn/post/5', 'juejin')
    const verdict = interpretSnapshot('juejin', sanitizePageSnapshot(raw)!)
    expect(verdict.kind).toBe('read')
    if (verdict.kind !== 'read') return
    expect(verdict.reading.missing).toEqual(['likes', 'favorites'])
    expect(verdict.reading.status).toBe('partial')
  })

  it('reports challenge pages without an article as not readable', () => {
    const raw = collect(
      '<body>Please wait...</body>',
      'https://juejin.cn/post/5',
      'juejin',
    ) as Record<string, unknown>
    // jsdom 不实现 innerText，这里补上页面文字模拟浏览器结果。
    const verdict = interpretSnapshot(
      'juejin',
      sanitizePageSnapshot({ ...raw, text: 'Please wait...' })!,
    )
    expect(verdict).toMatchObject({ kind: 'failed', code: 'VERIFICATION_REQUIRED' })
  })
})
