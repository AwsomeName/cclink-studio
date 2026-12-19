import { copyTextToClipboard } from '../../utils/clipboard'
import { useToastStore } from '../../components/common/Toast'

export async function copyMarkdownCode(code: string): Promise<void> {
  try {
    await copyTextToClipboard(code)
    useToastStore.getState().show('代码块已复制', 'success')
  } catch (error) {
    useToastStore.getState().show(`复制失败: ${String(error)}`, 'error')
  }
}
