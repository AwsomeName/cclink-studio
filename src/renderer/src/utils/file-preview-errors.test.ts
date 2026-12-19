import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps preview dispatch shared and never retries failed previews via local readFile', () => {
  const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
  const preview = source('components/workbench/FilePreview.tsx')
  expect(preview).toContain('.renderFile(filePath)')
  expect(preview).not.toContain('.readFile(')
  const remote = source('features/cclink-remote/RemoteFileViewer.tsx')
  expect(remote).toContain('<FilePreviewSurface')
  for (const file of [remote, source('features/cclink-remote/remote-file-source.ts')]) {
    expect(file).not.toMatch(/cclinkStudio\.(fs|codexHostWorkspace)|dangerouslySetInnerHTML/)
  }
  expect(source('components/workbench/WorkbenchContent.tsx')).not.toContain('CodexHostFileViewer')
})

it('keeps one source search and one decoder for shared preview formats', () => {
  for (const view of [
    'components/workbench/SourceTextEditor',
    'features/cclink-remote/RemoteFileViewer',
  ]) {
    const code = readFileSync(new URL('../' + view + '.tsx', import.meta.url), 'utf8')
    expect(code).toContain('useSourceText(')
    expect(code).toContain('openAs(tab,')
    expect(code).not.toContain('workbench.openAs.')
    expect(code).toContain('<SourceFindBar')
    expect(code).toContain('<SourceTextArea')
    expect(code).not.toMatch(/findSourceTextMatches|setFindQuery|splitHitLine/)
  }
  for (const entry of ['fs/file-service', 'codexhost/codexhost-remote-provider']) {
    const code = readFileSync(new URL('../../../main/' + entry + '.ts', import.meta.url), 'utf8')
    expect(code).toContain('renderSharedPreview(')
    expect(code).not.toMatch(
      /renderAltiumPreview|previewOffice|isNativeMediaPreviewFileExtension|format === '(image|pdf|media|office|altium)'/,
    )
  }
})

it('shares the document renderer and HTML selector across both file sources', () => {
  const read = (path: string) =>
    readFileSync(new URL('../' + path + '.tsx', import.meta.url), 'utf8')
  const local = read('components/workbench/MarkdownEditor')
  const remote = read('features/cclink-remote/RemoteFileViewer')
  const shared = read('features/markdown/markdown-document-view')
  for (const source of [local, shared]) {
    expect(source).toContain('markdownDocumentExtensions(')
    expect(source).toContain('loadMarkdownDocument(')
    expect(source).toContain('<MarkdownDocumentView')
  }
  expect(remote).toContain('<ReadonlyMarkdownDocument')
  expect(remote).toContain('<OpenAsSelect')
  expect(remote).not.toMatch(/ConversationMarkdown|buildHtmlBrowserTabDraft|toLocalFileUrl/)
  expect(read('components/workbench/WorkbenchContent')).not.toContain(
    'activeTab.editorPresentation',
  )
})
