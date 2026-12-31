import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  insertReferenceAt,
  parseMessageParts,
  referenceAnchor,
  withMessageParts,
} from '@shared/message-parts'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { useImageImportJobs } from './image-import-jobs'
import {
  attachMarkdownImages,
  describeMarkdownImageAttach,
  markdownImageDestinations,
  planMarkdownImageAttachments,
} from './markdown-image-attachments'

const DOC = '/ws/日记/1125_周三.md'

describe('planMarkdownImageAttachments', () => {
  it('finds both image forms in order and resolves them beside the document', () => {
    expect(
      markdownImageDestinations(
        '![甲](1125.assets/a.png "t") 文字 <img src="1125.assets/b.png" alt="乙" title="&quot;原图&quot;" width="160">',
      ),
    ).toEqual(['1125.assets/a.png', '1125.assets/b.png'])
  })

  it('keeps local workspace images, counts network and outside references apart', () => {
    const plan = planMarkdownImageAttachments(
      [
        '![a](1125.assets/a.png)',
        '![a again](./1125.assets/a.png)',
        '![b](<../共享/b.png>)',
        '![net](https://example.com/c.png)',
        '![outside](/etc/d.png)',
      ].join('\n'),
      DOC,
      '/ws',
    )
    expect(plan).toEqual({
      local: ['/ws/日记/1125.assets/a.png', '/ws/共享/b.png'],
      remote: 1,
      outside: 1,
    })
  })
})

describe('attachMarkdownImages', () => {
  beforeEach(() => {
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    useImageImportJobs.setState({ jobs: {} })
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: { data: { result?: { blob: File }; error?: string } }) => void
        terminate() {}
        postMessage(file: File) {
          this.onmessage?.({
            data: file.name === 'bad.png' ? { error: '解码失败' } : { result: { blob: file } },
          })
        }
      },
    )
    vi.stubGlobal('window', {
      cclinkStudio: {
        fs: {
          stat: vi.fn(async () => ({ size: 1200 })),
          renderFile: vi.fn(async () => ({
            kind: 'image',
            mimeType: 'image/png',
            content: 'iVBORw0KGgo=',
          })),
        },
      },
    })
    vi.stubGlobal('atob', (value: string) => Buffer.from(value, 'base64').toString('binary'))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('attaches up to the per-message limit and leaves the rest as paths', async () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const markdown = Array.from({ length: 7 }, (_, i) => `![p${i}](1125.assets/p${i}.png)`)
      .concat('![net](https://example.com/x.png)')
      .join('\n')
    const result = await attachMarkdownImages({
      conversationId,
      markdown,
      documentPath: DOC,
      workspaceRoot: '/ws',
    })
    expect(result).toMatchObject({ attached: 5, pathOnly: 2, remote: 1 })
    expect(describeMarkdownImageAttach(result)).toBe(
      '附带 5 张图片，另 2 张只附路径，1 张网络图片未下载',
    )
    expect(useImageImportJobs.getState().jobs[`local:${conversationId}`]).toBeUndefined()
    expect(useAgentStore.getState().conversations[conversationId].pendingImages).toHaveLength(5)
  })

  it('reserves the draft before file reads and counts only accepted images after decoding', async () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const result = attachMarkdownImages({
      conversationId,
      markdown: '![a](bad.png) ![b](ok.png)',
      documentPath: DOC,
      workspaceRoot: '/ws',
    })
    expect(useImageImportJobs.getState().jobs[`local:${conversationId}`]?.busy).toBe(true)
    expect(await result).toMatchObject({ attached: 1, pathOnly: 1 })
    expect(
      useAgentStore
        .getState()
        .conversations[conversationId].pendingImages?.map((image) => image.name),
    ).toEqual(['ok.png'])
    expect(useImageImportJobs.getState().jobs[`local:${conversationId}`]?.error).toContain(
      '解码失败',
    )
  })

  it('does nothing when the text has no local image', async () => {
    const conversationId = useAgentStore.getState().activeConversationId
    const result = await attachMarkdownImages({
      conversationId,
      markdown: '没有图片的段落',
      documentPath: DOC,
      workspaceRoot: '/ws',
    })
    expect(result).toEqual({ attached: 0, pathOnly: 0, remote: 0 })
    expect(describeMarkdownImageAttach(result)).toBe('')
  })

  it('tracks shared images through deletion and undo without claiming manual attachments', async () => {
    const state = useAgentStore.getState()
    const id = state.activeConversationId
    const chat = () => useAgentStore.getState().conversations[id]
    const add = (path: string) => {
      const result = insertReferenceAt(
        chat().input,
        { kind: 'file', label: path, ref: { type: 'file', path } },
        { start: 0, end: 0 },
      )
      if (result.status !== 'inserted') throw Error(result.reason)
      state.setInput(result.value, id)
      return result
    }
    const attach = (referenceId?: string) =>
      attachMarkdownImages({
        conversationId: id,
        referenceId,
        documentPath: DOC,
        workspaceRoot: '/ws',
        markdown: '![a](same.png)',
      })
    const a = add('a.md')
    const b = add('b.md')
    await Promise.all([attach(a.id), attach(b.id)])
    const original = chat().pendingImages
    expect(original).toHaveLength(1)
    state.setInput(a.value, id)
    expect(chat().pendingImages).toEqual(original)
    state.setInput('', id)
    expect(chat().pendingImages).toEqual([])
    state.setInput(a.value, id)
    expect(chat().pendingImages).toEqual(original)
    state.setInput(b.value, id)
    expect(chat().pendingImages).toEqual(original)
    state.addPendingImages(original!, id)
    state.setInput('', id)
    expect(chat().pendingImages).toEqual(original)
    const c = add('c.md')
    await attach(c.id)
    state.setInput('', id)
    expect(chat().pendingImages).toEqual(original)
  })
  it('retains a shared picture when the second reference arrives at the image limit', async () => {
    const state = useAgentStore.getState()
    const conversationId = state.activeConversationId
    const chat = () => useAgentStore.getState().conversations[conversationId]
    const add = async (path: string, markdown: string) => {
      const result = insertReferenceAt(
        chat().input,
        { kind: 'file', label: path, ref: { type: 'file', path } },
        { start: 0, end: 0 },
      )
      if (result.status !== 'inserted') throw Error(result.reason)
      state.setInput(result.value, conversationId)
      await attachMarkdownImages({
        conversationId,
        referenceId: result.id,
        markdown,
        documentPath: DOC,
        workspaceRoot: '/ws',
      })
      return result
    }
    await add('one.md', '![](same.png) ![](b.png) ![](c.png) ![](d.png) ![](e.png)')
    expect(chat().pendingImages).toHaveLength(5)
    await add('two.md', '![](same.png)')
    const second = parseMessageParts(chat().input).refs.find((r) => r.label === 'two.md')!
    state.setInput(
      withMessageParts({ body: referenceAnchor(second), refs: [second], files: [] }),
      conversationId,
    )
    expect(chat().pendingImages?.map((i) => i.name)).toEqual(['same.png'])
  })

  it.each(['delete', 'workspace', 'conversation'])(
    'drops late automatic images after %s',
    async (change) => {
      const state = useAgentStore.getState()
      const workspace = useWorkspaceStore.getState()
      const id = state.activeConversationId
      const result = insertReferenceAt(
        '',
        {
          kind: 'file-range',
          label: 'a',
          ref: { type: 'file-range', sourceSnapshot: '![a](a.png)' },
        },
        { start: 0, end: 0 },
      )
      if (result.status !== 'inserted') throw Error(result.reason)
      state.setInput(result.value, id)
      const pending = attachMarkdownImages({
        conversationId: id,
        referenceId: result.id,
        documentPath: DOC,
        workspaceRoot: '/ws',
        markdown: '![a](a.png)',
      })
      if (change === 'delete') state.setInput('', id)
      if (change === 'workspace')
        useWorkspaceStore.setState({ generation: workspace.generation + 1 })
      if (change === 'conversation') state.createConversation({ activate: true })
      try {
        expect((await pending).attached).toBe(0)
        expect(useAgentStore.getState().conversations[id].pendingImages).toEqual([])
      } finally {
        useWorkspaceStore.setState(workspace, true)
      }
    },
  )

  it('keeps unreadable images as paths', async () => {
    const conversationId = useAgentStore.getState().activeConversationId
    ;(window.cclinkStudio.fs.stat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('gone'),
    )
    const result = await attachMarkdownImages({
      conversationId,
      markdown: '![a](1125.assets/a.png)\n![b](1125.assets/b.png)',
      documentPath: DOC,
      workspaceRoot: '/ws',
    })
    expect(result).toMatchObject({ attached: 1, pathOnly: 1 })
  })
})
