import { fileFormat } from '@shared/file-types'
export interface HtmlTabDraft {
  type: 'browser' | 'editor'
  title: string
  icon: string
  filePath: string
  initialUrl?: string
}

export { isHtmlFileExtension } from '@shared/file-types'
export function isHtmlFilePath(path?: string) {
  return !!path && fileFormat(path) === 'html'
}

export function toLocalFileUrl(filePath: string): string {
  const url = new URL('file:///')
  // URL.pathname preserves escape sequences. A filesystem path contains literal percent signs.
  url.pathname = filePath.replaceAll('%', '%25')
  return url.href
}

export function buildHtmlBrowserTabDraft(filePath: string, title: string): HtmlTabDraft {
  return {
    type: 'browser',
    title,
    icon: '🌐',
    filePath,
    initialUrl: toLocalFileUrl(filePath),
  }
}

export function buildHtmlTextTabDraft(filePath: string, title: string): HtmlTabDraft {
  return {
    type: 'editor',
    title,
    icon: '</>',
    filePath,
  }
}
