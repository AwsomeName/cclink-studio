import type { Page } from 'playwright-core'
import type { DispatchPermit } from '../../publishing-platform-contract'

export const ZHIHU_BODY_SELECTOR = '.public-DraftEditor-content[contenteditable="true"]'

/**
 * Clears the signed Zhihu DraftEditor contenteditable and pastes trusted formatted HTML
 * via ClipboardEvent so Draft.js preserves headings, paragraphs and verified image blocks.
 */
export async function pasteZhihuFormattedBody(
  page: Page,
  selector: string,
  trustedHtml: string,
  permit: DispatchPermit,
): Promise<{ filled: string }> {
  if (
    new URL(page.url()).origin !== 'https://zhuanlan.zhihu.com' ||
    selector !== ZHIHU_BODY_SELECTOR
  ) {
    throw new Error('格式化正文目标不是受支持的知乎编辑器')
  }
  const body = page.locator(selector)
  // A center click can land on an atomic image or its caption. Focus the
  // signed contenteditable itself so Select All targets the document.
  await body.focus()
  permit()
  await body.press('ControlOrMeta+a')
  permit()
  await body.press('Backspace')
  const empty = await body.evaluate(
    (element) =>
      !element.querySelector('img') && !(element.textContent ?? '').replace(/[\s\u200b]/gu, ''),
  )
  if (!empty) throw new Error('知乎旧正文未完整清空，已停止粘贴，避免重复正文或图片')
  permit()
  await body.evaluate((element, html) => {
    const data = new DataTransfer()
    data.setData('text/html', html)
    data.setData(
      'text/plain',
      new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '',
    )
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  }, trustedHtml)
  return { filled: selector }
}
