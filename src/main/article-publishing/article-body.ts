import { finalDraftBody } from '../../shared/article-publishing/final-draft'
import { createHash } from 'node:crypto'
import { readFile, lstat } from 'node:fs/promises'
import MarkdownIt from 'markdown-it'
import type { ArticlePublishingState } from '../../shared/article-publishing/article-publishing-types'

async function readFrozenMarkdown(state: ArticlePublishingState): Promise<string> {
  const info = await lstat(state.source.markdownPath)
  if (!info.isFile() || info.size !== state.source.size || info.mtimeMs !== state.source.modifiedAt)
    throw new Error('原 Markdown 已变化，不能填写冻结任务')
  const bytes = await readFile(state.source.markdownPath)
  if (state.source.hash && createHash('sha256').update(bytes).digest('hex') !== state.source.hash)
    throw Error('原 Markdown 已变化，不能填写冻结任务')
  return bytes.toString('utf8')
}

/** Frozen source + observed image URLs, never Agent-authored replacement HTML. */
export async function prepareArticleMarkdown(state: ArticlePublishingState): Promise<string> {
  let markdown = await readFrozenMarkdown(state)
  const replacements = state.assets
    .flatMap((asset) => {
      const url = asset.kind === 'local' ? asset.platformUrl : asset.sourcePath
      if (!url || (asset.kind === 'local' && asset.status !== 'uploaded'))
        throw new Error(`图片尚未核验：${asset.displayPath}`)
      if (!/^https?:\/\//u.test(url)) throw new Error('图片地址不是可显示的网页地址')
      return asset.occurrences.map((o) => ({ ...o, url }))
    })
    .sort((a, b) => b.start - a.start)
  for (const occurrence of replacements)
    markdown = markdown.slice(0, occurrence.start) + occurrence.url + markdown.slice(occurrence.end)
  return finalDraftBody(markdown)
}

/** Frozen source rendered before platform image URLs exist. Used only for text comparison. */
export async function prepareArticleUnresolvedBody(state: ArticlePublishingState): Promise<string> {
  return new MarkdownIt({ html: false, linkify: false }).render(
    finalDraftBody(await readFrozenMarkdown(state)),
  )
}

export async function prepareArticleBody(state: ArticlePublishingState): Promise<string> {
  return new MarkdownIt({ html: false, linkify: false }).render(await prepareArticleMarkdown(state))
}
