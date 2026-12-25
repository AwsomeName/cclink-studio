import type {
  PublicationMetricKey,
  PublicationMetricsPlatform,
} from '../../shared/ipc/publication-metrics'

/**
 * 各平台作品页的只读选择器。脚本只读取 DOM 文字和少量属性，不点击、不滚动、不发请求；
 * 交回的内容按不可信数据处理。选择器按优先级排列，读不到就留空，
 * 由 page-parsers 记为 null。
 *
 * 2026-12-25 用未登录的公开文章页只读核对过：
 * - CSDN：阅读、点赞、收藏、评论数已核对；抽查的文章都没有评论，评论条目选择器未核对。
 * - 掘金：四项数据和评论条目已核对。侧栏评论 badge 加载前是 0，因此只取评论区标题。
 * - 知乎：未登录时是安全验证页，没有绕过，选择器和内嵌数据未核对，需登录后验收。
 */
interface CollectConfig {
  article: string[]
  countAttrs: string[]
  fields: Partial<Record<PublicationMetricKey, string[]>>
  /** 同一选择器会命中日期、作者等其他文字时，只保留包含该词的候选。 */
  mustInclude?: Partial<Record<PublicationMetricKey, string>>
  /** 加载前会先显示 0 的指标：该元素显示有数量时，不采信候选里的 0。 */
  zeroCheck?: Partial<Record<PublicationMetricKey, string>>
  comment: { items: string[]; idAttrs: string[]; author: string[]; text: string[] }
  initialData?: { id: string; keys: string[] }
}

const CONFIGS: Record<PublicationMetricsPlatform, CollectConfig> = {
  csdn: {
    article: ['#content_views', '#article_content'],
    countAttrs: [],
    fields: {
      views: ['.simple-meta-row .simple-meta-entry', '.bar-content .read-count'],
      likes: ['#sidebar-likeCount'],
      favorites: ['#sidebar-collect span'],
      comments: ['a.sidebar-item.go-side-comment span'],
    },
    mustInclude: { views: '阅读' },
    comment: {
      items: ['.comment-list-box .comment-list-item', '.comment-list .comment-line-box'],
      idAttrs: ['data-commentid', 'data-comment-id', 'data-id'],
      author: ['.name', '.user-name', '.nick-name'],
      text: ['.new-comment', '.comment-content', '.comment-text'],
    },
  },
  zhihu: {
    article: ['.Post-RichText', '.Post-RichTextContainer'],
    countAttrs: ['aria-label'],
    fields: {
      likes: ['.Post-content .VoteButton--up', '.VoteButton--up'],
      comments: ['.BottomActions-CommentBtn', '.ContentItem-actions button[class*="Comment"]'],
    },
    comment: {
      items: ['.Comments-container [data-id]', '.CommentItemV2'],
      idAttrs: ['data-id'],
      author: ['.UserLink-link', 'a[href*="/people/"]'],
      text: ['.CommentContent', '.CommentRichText'],
    },
    initialData: {
      id: 'js-initialData',
      keys: ['voteupCount', 'commentCount', 'favlistsCount', 'collectedCount'],
    },
  },
  juejin: {
    article: ['.article-content', '#article-root', '.markdown-body'],
    countAttrs: ['badge'],
    fields: {
      views: ['.author-info-block .views-count'],
      // 点赞和点踩同用 icon-zan，要排除点踩；动态数据就绪前的 badge 不可信。
      likes: [
        '.article-suspended-panel.dynamic-data-ready .panel-btn[badge]:not(.downvote-btn):has(.icon-zan)',
      ],
      favorites: [
        '.article-suspended-panel.dynamic-data-ready .panel-btn[badge]:has(.icon-collect)',
      ],
      comments: ['#comment-box > .title'],
    },
    mustInclude: { comments: '评论' },
    // 底部操作栏的评论数含回复，口径不同，只用来识破假的 0。
    zeroCheck: { comments: '.action-bar .action-left > .downvote-btn + .action' },
    comment: {
      items: ['.comment-item[data-cid]'],
      idAttrs: ['data-cid'],
      author: ['.comment-header .username .name'],
      text: ['.comment-content > .content'],
    },
  },
}

const COLLECT_BODY = String.raw`(cfg) => {
  const bounded = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max)
  const all = (root, sel) => { try { return Array.from(root.querySelectorAll(sel)) } catch (e) { return [] } }
  const first = (root, sels) => { for (const s of sels) { const el = all(root, s)[0]; if (el) return el } return null }
  const article = first(document, cfg.article)
  const fields = {}
  for (const key of Object.keys(cfg.fields)) {
    const out = []
    const word = (cfg.mustInclude || {})[key]
    for (const sel of cfg.fields[key]) {
      const matched = all(document, sel).filter((el) => !word || (el.textContent || '').includes(word))
      for (const el of matched.slice(0, 3)) {
        for (const attr of cfg.countAttrs) { const v = el.getAttribute(attr); if (v) out.push(bounded(v, 120)) }
        const t = bounded(el.textContent, 120)
        if (t) out.push(t)
      }
      if (out.length >= 8) break
    }
    const checkSel = (cfg.zeroCheck || {})[key]
    const checkEl = checkSel ? all(document, checkSel)[0] : null
    const fakeZero = !!checkEl && /[1-9]/.test(checkEl.textContent || '')
    fields[key] = out.filter((t) => !fakeZero || /[1-9]/.test(t)).slice(0, 8)
  }
  const data = {}
  if (cfg.initialData) {
    const el = document.getElementById(cfg.initialData.id)
    const raw = el ? el.textContent || '' : ''
    const m = location.pathname.match(/\/p\/(\d+)/)
    if (raw && raw.length < 4000000 && m) {
      try {
        const parsed = JSON.parse(raw)
        const entity = parsed && parsed.initialState && parsed.initialState.entities
          && parsed.initialState.entities.articles && parsed.initialState.entities.articles[m[1]]
        if (entity && typeof entity === 'object')
          for (const k of cfg.initialData.keys)
            if (typeof entity[k] === 'number' && isFinite(entity[k])) data[k] = entity[k]
      } catch (e) {}
    }
  }
  const comments = []
  const seen = new Set()
  for (const sel of cfg.comment.items) {
    for (const el of all(document, sel)) {
      if (comments.length >= 50) break
      if (seen.has(el)) continue
      seen.add(el)
      let id = ''
      for (const a of cfg.comment.idAttrs) { const v = el.getAttribute(a); if (v) { id = v; break } }
      const textEl = first(el, cfg.comment.text)
      const text = bounded(textEl && textEl.textContent, 1000)
      if (!text) continue
      const authorEl = first(el, cfg.comment.author)
      comments.push({ id: bounded(id, 80), author: bounded(authorEl && authorEl.textContent, 80), text })
    }
    if (comments.length) break
  }
  return {
    url: location.href,
    title: bounded(document.title, 200),
    text: bounded(document.body && document.body.innerText, 3000),
    hasArticle: !!article && bounded(article.textContent, 200).length >= 20,
    fields,
    data,
    comments,
  }
}`

/** 生成固定的采集脚本；配置是本文件内常量，不接受渲染进程或页面传入的内容。 */
export function buildCollectScript(platform: PublicationMetricsPlatform): string {
  return `(${COLLECT_BODY})(${JSON.stringify(CONFIGS[platform])})`
}
