import type { Tab } from '../types'
import { fileFormat } from '@shared/file-types'
import { isMarkdownDocumentPath } from '@shared/markdown-document'

export function isMarkdownPath(path?: string): boolean {
  return !path || isMarkdownDocumentPath(path)
}

/** Available presentations only; never promises an unsupported editor. */
export function contentPresentation(tab: Tab): {
  label: string
  detail: string
  options: Array<{ id: string; label: string }>
  selected: string
} | null {
  const remote = tab.type === 'remote-file'
  if (remote && !tab.remoteFile) return null
  const path = remote ? tab.remoteFile?.path : tab.filePath
  const format = fileFormat(path ?? '')
  const editor = tab.type === 'editor'
  const browser = tab.type === 'browser'
  if ((remote || editor || browser) && (format === 'html' || (format === 'markdown' && !browser))) {
    const html = format === 'html'
    const document = { id: format, label: html ? '网页预览' : remote ? '正文预览' : '正文编辑' }
    const source = { id: 'source', label: html ? 'HTML 源码' : 'Markdown 源码' }
    const showSource = remote
      ? (html && tab.remoteFile?.line) || tab.editorPresentation === 'source'
      : editor && (html || tab.editorPresentation === 'source')
    return {
      label: html ? '网页' : 'Markdown',
      detail: remote ? '预览和源码来自同一远程文件' : '切换打开方式不创建文件副本',
      selected: showSource ? 'source' : format,
      options: editor && html ? [source, document] : [document, source],
    }
  }
  if (remote && tab.remoteTextPreview) {
    return {
      label: '文件预览',
      detail: '查看图形或文件源码',
      selected: tab.remoteFile?.line || tab.editorPresentation === 'source' ? 'source' : 'preview',
      options: [
        { id: 'preview', label: '图形预览' },
        { id: 'source', label: '源码' },
      ],
    }
  }
  if (editor) {
    const selected = path ? 'source' : 'markdown'
    return {
      label: path ? '源码' : 'Markdown',
      detail: '编辑与保存沿用当前文件',
      selected,
      options: [{ id: selected, label: path ? '文本 / 代码' : '正文编辑' }],
    }
  }
  if (browser)
    return {
      label: '网页',
      detail: '原浏览器页面、账号与任务上下文保持不变',
      selected: 'html',
      options: [{ id: 'html', label: '浏览网页' }],
    }
  if (tab.type === 'model')
    return {
      label: '3D',
      detail: '模型查看；STEP 转换与受限修改需要已配置的 CAD 后端',
      selected: 'model',
      options: [{ id: 'model', label: '3D 查看' }],
    }
  if (
    tab.type === 'hardware-gerber' ||
    (tab.type === 'file-preview' && (format === 'altium' || format === 'kicad'))
  )
    return {
      label: '电路',
      detail: '只读查看图纸 / 板层；不会修改原工程',
      selected: 'circuit',
      options: [{ id: 'circuit', label: '电路预览（只读）' }],
    }
  if (tab.type === 'file-preview')
    return {
      label: '文件预览',
      detail: '支持的格式由原查看器展示；不支持时可使用系统应用打开',
      selected: 'preview',
      options: [{ id: 'preview', label: '预览（只读）' }],
    }
  return null
}
