import type { Page } from 'playwright-core'
import type { DispatchPermit } from '../../publishing-platform-contract'

export async function fillWeiboBody(
  page: Page,
  selector: string,
  text: string,
  permit: DispatchPermit,
): Promise<{ filled: string }> {
  if (new URL(page.url()).origin !== 'https://weibo.com' || new URL(page.url()).pathname !== '/') {
    throw new Error('微博正文需要当前编辑器的主进程派发许可')
  }
  const body = page.locator(selector)
  if (
    !(await body.evaluate(
      (element) =>
        element instanceof HTMLTextAreaElement &&
        element.getAttribute('placeholder') === '有什么新鲜事想分享给大家？',
    ))
  ) {
    throw new Error('微博正文目标不是当前图文编辑器')
  }
  permit()
  await body.fill(text)
  return { filled: selector }
}
