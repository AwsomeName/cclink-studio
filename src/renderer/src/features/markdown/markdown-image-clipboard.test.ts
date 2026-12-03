import { describe, expect, it, vi } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state'
import {
  canCopyMarkdownImageBytes,
  loadMarkdownImageBlob,
  markdownImageLeafText,
  selectedMarkdownImageSource,
} from './markdown-image-clipboard'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    text: { group: 'inline' },
    image: {
      group: 'block',
      attrs: { src: { default: null }, markdownSrc: { default: null } },
    },
  },
})

function stateWithImage(src: string): EditorState {
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('前文')]),
    schema.node('image', { src, markdownSrc: src }),
  ])
  return EditorState.create({ doc })
}

describe('markdown image clipboard', () => {
  it('resolves the clicked image beside the document', () => {
    const state = stateWithImage('assets/a.png')
    const imagePos = state.doc.firstChild!.nodeSize
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, imagePos)))

    expect(selectedMarkdownImageSource(selected, '/docs/note.md')).toBe('/docs/assets/a.png')
  })

  it('ignores a text selection', () => {
    const state = stateWithImage('assets/a.png')
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 3)))

    expect(selectedMarkdownImageSource(selected, '/docs/note.md')).toBeNull()
  })

  it('copies bytes only for local files and inline data images', () => {
    expect(canCopyMarkdownImageBytes('/docs/a.png')).toBe(true)
    expect(canCopyMarkdownImageBytes('data:image/png;base64,iVBORw==')).toBe(true)
    expect(canCopyMarkdownImageBytes('https://example.com/a.png')).toBe(false)
  })

  it('reads local images through the file reader', async () => {
    const reader = {
      readLocalImage: vi.fn().mockResolvedValue({ content: 'iVBORw==', mimeType: 'image/png' }),
    }

    const blob = await loadMarkdownImageBlob('/docs/a.png', reader)

    expect(reader.readLocalImage).toHaveBeenCalledWith('/docs/a.png')
    expect(blob.type).toBe('image/png')
    expect(blob.size).toBe(4)
  })

  it('decodes inline data images without a file read', async () => {
    const reader = { readLocalImage: vi.fn() }

    const blob = await loadMarkdownImageBlob('data:image/jpeg;base64,/9g=', reader)

    expect(reader.readLocalImage).not.toHaveBeenCalled()
    expect(blob.type).toBe('image/jpeg')
  })

  it('keeps the Markdown destination as the plain-text flavor', () => {
    expect(
      markdownImageLeafText({
        type: { name: 'image' },
        attrs: { src: '/docs/assets/a.png', markdownSrc: 'assets/a.png' },
      }),
    ).toBe('assets/a.png')
    expect(markdownImageLeafText({ type: { name: 'hardBreak' }, attrs: {} })).toBe('')
  })
})
