import type { Page } from 'playwright-core'
import type {
  DispatchPermit,
  PlatformBodyWriteInput,
  PlatformImageUploadInput,
} from '../../publishing-platform-contract'
import { ensureJuejinEditorMode } from './juejin-editor-mode'

export async function writeJuejinBody(
  page: Page,
  input: PlatformBodyWriteInput,
  permit: DispatchPermit,
): Promise<{ filled: string }> {
  if (
    !/^\/editor\/drafts\/\d+$/u.test(new URL(page.url()).pathname) ||
    input.selector !== '.CodeMirror textarea'
  ) {
    throw new Error('正文目标不是掘金原稿 Markdown 编辑器')
  }
  await ensureJuejinEditorMode(page, 'edit', permit)
  permit()
  const editorInput = page.locator('.CodeMirror textarea')
  await editorInput.press('ControlOrMeta+a')
  permit()
  await editorInput.press('Backspace')
  const empty = await page.evaluate(
    () =>
      (
        document.querySelector('.CodeMirror') as
          | (HTMLElement & { CodeMirror?: { getValue(): string } })
          | null
      )?.CodeMirror?.getValue() === '',
  )
  if (!empty) throw new Error('掘金正文未清空，停止写入')
  permit()
  await editorInput.fill(input.text)
  permit()
  await ensureJuejinEditorMode(page, 'preview', permit)
  return { filled: input.selector }
}

export async function uploadJuejinImage(
  page: Page,
  input: PlatformImageUploadInput,
  permit: DispatchPermit,
): Promise<{
  dispatched: 'paste'
  files: string[]
  uploadVerified: false
  next: string
}> {
  if (
    input.selector !== '.CodeMirror' ||
    !/^\/editor\/drafts\/\d+$/u.test(new URL(page.url()).pathname) ||
    input.paths.length !== 1
  ) {
    throw new Error('掘金图片粘贴只允许原稿中的单张冻结图片')
  }
  const filePath = input.paths[0]
  const mime = /\.png$/iu.test(filePath)
    ? 'image/png'
    : /\.jpe?g$/iu.test(filePath)
      ? 'image/jpeg'
      : /\.webp$/iu.test(filePath)
        ? 'image/webp'
        : null
  if (!mime) throw new Error('不支持的正文图片类型')
  if (!input.readImageBytes) throw new Error('缺少宿主冻结图片读取许可')
  const bytes = Buffer.from(await input.readImageBytes())
  permit()
  await ensureJuejinEditorMode(page, 'edit', permit)
  permit()
  await page.locator('.CodeMirror textarea').focus()
  permit()
  await page.locator('.CodeMirror').evaluate(
    (element, payload) => {
      const data = new DataTransfer()
      const decoded = Uint8Array.from(atob(payload.base64), (c) => c.charCodeAt(0))
      data.items.add(new File([decoded], payload.name, { type: payload.mime }))
      const textarea = element.querySelector('textarea')
      if (!textarea) throw new Error('掘金图片粘贴输入区已消失')
      textarea.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      )
    },
    { base64: bytes.toString('base64'), mime, name: filePath.split('/').pop()! },
  )
  return {
    dispatched: 'paste',
    files: [filePath.split('/').pop()!],
    uploadVerified: false,
    next: '核验平台新增图片及加载结果；粘贴事件派发不等于上传成功',
  }
}
