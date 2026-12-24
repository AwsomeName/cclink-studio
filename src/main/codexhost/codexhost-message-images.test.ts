import { describe, expect, it } from 'vitest'
import { CodexHostMessageImages } from './codexhost-message-images'

/** Distinct valid GIFs of equal length. */
const gif = (tail: number) =>
  'data:image/gif;base64,' +
  Buffer.concat([
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'),
    Buffer.from([tail]),
  ]).toString('base64')

describe('CodexHostMessageImages', () => {
  it('keeps a reused path-only preview ahead of images the Host can send again', () => {
    const images = new CodexHostMessageImages(gif(1).length * 2)
    const receipt = images.submitted('s', 'c', [{ url: gif(1) }])
    images.confirm('s', 't', receipt)
    const inline = (url: string) =>
      images.project('s', 'other', undefined, false, [{ type: 'image', url }])[0]!
    const echo = () => images.project('s', 't', 'c', true, [{ type: 'localImage', path: 'p' }])[0]
    const second = inline(gif(2))
    const sent = echo()!
    const third = inline(gif(3))
    expect(images.read('s', second)).toBeUndefined()
    expect(images.read('s', sent)).toBe(gif(1))
    // Opening a preview counts as use too.
    images.read('s', third)
    images.read('s', sent)
    inline(gif(4))
    expect(images.read('s', third)).toBeUndefined()
    expect(echo()).toBe(sent)
  })
})
