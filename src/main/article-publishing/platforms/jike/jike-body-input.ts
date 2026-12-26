import type { Page } from 'playwright-core'
import type { DispatchPermit } from '../../publishing-platform-contract'

export async function fillJikeBody(
  page: Page,
  selector: string,
  text: string,
  permit: DispatchPermit,
): Promise<{ filled: string }> {
  if (
    new URL(page.url()).origin !== 'https://web.okjike.com' ||
    new URL(page.url()).pathname !== '/following'
  ) {
    throw new Error('即刻正文需要当前编辑器的主进程派发许可')
  }
  const body = page.locator(selector)
  if (
    (await body.count()) !== 1 ||
    !(await body.evaluate(
      (element) =>
        element instanceof HTMLElement &&
        element.isContentEditable &&
        element.getAttribute('role') === 'textbox',
    ))
  ) {
    throw new Error('即刻正文目标不是当前图文编辑器')
  }
  permit()
  await body.fill(text)
  return { filled: selector }
}
