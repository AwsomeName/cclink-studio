import { describe, expect, it, vi } from 'vitest'
vi.mock('../../../stores/browser-download-store', () => ({ useBrowserDownloadStore: {} }))
import { messageImageLocalPath } from './message-image-context-actions'

const target = (src: string, workspaceKey: string | null = '/Users/me/My Notes') => ({
  kind: 'message-image' as const,
  src,
  title: '',
  workspaceKey,
})

describe('messageImageLocalPath', () => {
  it('resolves relative, absolute and file URLs to image paths', () => {
    expect(messageImageLocalPath(target('图/a%20b.png'))).toBe('/Users/me/My Notes/图/a b.png')
    expect(messageImageLocalPath(target('./x/../y.JPG'))).toBe('/Users/me/My Notes/y.JPG')
    expect(messageImageLocalPath(target('/tmp/图 1.webp', null))).toBe('/tmp/图 1.webp')
    expect(messageImageLocalPath(target('file:///tmp/a%20b.svg', null))).toBe('/tmp/a b.svg')
  })
  it('does not read or copy files outside the conversation project', () => {
    for (const src of ['../other.png', '/Users/me/My Notes2/a.png', 'file:///tmp/a.png'])
      expect(messageImageLocalPath(target(src))).toBeUndefined()
  })
  it('rejects web URLs, non-images and relative paths without a local workspace', () => {
    expect(messageImageLocalPath(target('https://e.test/a.png'))).toBeUndefined()
    expect(messageImageLocalPath(target('//e.test/a.png'))).toBeUndefined()
    expect(messageImageLocalPath(target('notes.md'))).toBeUndefined()
    expect(messageImageLocalPath(target('a.png', null))).toBeUndefined()
    expect(messageImageLocalPath(target('a.png', 'cclink://e/w'))).toBeUndefined()
  })
})
