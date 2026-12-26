import type { Page } from 'playwright-core'
import type {
  DispatchPermit,
  PlatformFrameBodyWriteInput,
} from '../../publishing-platform-contract'

/**
 * The current CSDN CKEditor does not mark locator.fill's input event dirty.
 * A real, non-editing key event lets its existing change listener/60s autosave run.
 * Pin the element: a replacement iframe must not receive the follow-up key.
 */
export async function writeCsdnFrameBody(
  page: Page,
  input: PlatformFrameBodyWriteInput,
  permit: DispatchPermit,
): Promise<{ filled: string; frame: string }> {
  const frameLocator = page.frameLocator(input.frameSelector)
  const body = await frameLocator.locator(input.selector).elementHandle()
  if (!body) throw new Error('CSDN 正文编辑区域已经失效')
  try {
    permit()
    if (input.trustedHtml !== undefined) {
      await page.evaluate(async (html) => {
        const editor = (
          window as unknown as {
            CKEDITOR?: {
              instances?: {
                editor?: {
                  status: string
                  setData(html: string, done: () => void): void
                  fire(name: string): void
                }
              }
            }
          }
        ).CKEDITOR?.instances?.editor
        if (editor?.status !== 'ready') throw new Error('CSDN 正文编辑器未就绪')
        await new Promise<void>((resolve) => editor.setData(html, resolve))
      }, input.trustedHtml)
      permit()
      await page.evaluate(() => {
        const editor = (
          window as unknown as {
            CKEDITOR?: { instances?: { editor?: { fire(name: string): void } } }
          }
        ).CKEDITOR?.instances?.editor
        if (!editor) throw new Error('正文编辑器已失效')
        editor.fire('change')
      })
    } else {
      await body.fill(input.value ?? '')
      permit()
      await body.press('ArrowRight')
    }
    return { filled: input.selector, frame: input.frameSelector }
  } finally {
    await body.dispose()
  }
}
