// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { getEditorContextSurface } from '../context-actions/editor-context-surface'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import {
  clearRemoteFileDraft,
  getRemoteFileDraft,
  rememberRemoteFileDraft,
  restoreRemoteFileDraft,
} from '../../utils/remote-file-draft-registry'
import { useWorkspaceStore } from '../../stores/workspace-store'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { describe, it, expect, vi } from 'vitest'
import { SourceTextArea, splitHitLine } from '../../components/workbench/source-text-surface'
import { RemoteFileViewer } from '../cclink-remote/RemoteFileViewer'
describe('read-only search location', () => {
  it('marks only the requested one-based line and preserves the original text', () => {
    expect(splitHitLine('一\n二\n三', 2)).toEqual(['一\n', '二', '\n三'])
    expect(splitHitLine('x', 1)).toEqual(['', 'x', ''])
    expect(splitHitLine('x', 2)).toBeNull()
  })
})

it('selects only the file text with select-all in read-only source', () => {
  vi.stubGlobal('React', React)
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  act(() =>
    root.render(
      <>
        <p>toolbar</p>
        <SourceTextArea readOnly value={'const a = 1\nconst b = 2'} aria-label="源码" />
      </>,
    ),
  )
  const area = el.querySelector('[role="textbox"]')!
  const press = new KeyboardEvent('keydown', {
    key: 'a',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  })
  act(() => void area.dispatchEvent(press))
  expect(press.defaultPrevented).toBe(true)
  expect(window.getSelection()?.toString()).toBe('const a = 1\nconst b = 2')
  act(() => root.unmount())
  el.remove()
  vi.unstubAllGlobals()
})

it('moves an existing read-only file tab to the next chosen hit', () => {
  const workspaceRef = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'm',
    workspaceId: '/project',
    path: '/project',
  } as const
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  const file = {
    serverId: 'm',
    workspaceId: '/project',
    workspacePath: '/project',
    path: '/project/file',
  }
  const options = {
    type: 'remote-file',
    title: 'file',
    icon: '',
    workspaceRef,
    filePath: file.path,
  } as const
  for (const line of [2, 5])
    useTabStore.getState().openTab({ ...options, remoteFile: { ...file, line } })
  const tabs = useTabStore.getState().tabs.filter((tab) => tab.remoteFile?.path === file.path)
  expect(tabs).toHaveLength(1)
  expect(tabs[0]?.remoteFile?.line).toBe(5)
  useTabStore.getState().openTab({ ...options, remoteFile: file })
  expect(
    useTabStore.getState().tabs.find((t) => t.id === tabs[0].id)?.remoteFile?.line,
  ).toBeUndefined()
})

const pdf = vi.hoisted(() => ({ opened: 0 }))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  RenderingCancelledException: class extends Error {},
  getDocument: () => {
    pdf.opened += 1
    return {
      promise: Promise.resolve({ numPages: 2, getPage: () => new Promise(() => {}) }),
      destroy: vi.fn(),
    }
  },
}))
vi.mock('../../components/workbench/GerberLayerPreview', () => ({
  GerberGeometryView: () => <div>gerber-component</div>,
}))

it.each([
  [{ kind: 'pdf', content: new Uint8Array([1]), fileName: 'pages.pdf' }, '页码 1 / 2'],
  [{ kind: 'altium-project', documents: [], fileName: 'board.PrjPcb' }, '此工程没有图纸引用'],
  [{ kind: 'image', fileName: 'pic.png', mimeType: 'image/png', content: 'YQ==' }, '复制图片'],
  [{ kind: 'office-preview', fileName: 'a.docx', officeKind: 'word', blocks: [] }, 'Word 只读预览'],
  [
    {
      kind: 'spreadsheet-preview',
      fileName: 'a.xlsx',
      path: '/project/a.xlsx',
      sheetsTruncated: false,
      sheets: [
        {
          name: 'Sheet',
          hidden: false,
          rows: [],
          merges: [],
          totalRows: 0,
          totalColumns: 0,
          truncated: false,
          error: '空表',
        },
      ],
    },
    '空表',
  ],
  [{ kind: 'unsupported', reason: '超出限制' }, '超出限制'],
  [{ kind: 'gerber', geometry: {} }, 'gerber-component'],
  [
    { kind: 'stream', mediaKind: 'video', id: 'id', url: 'studio-remote-media://preview/id' },
    'video',
  ],
  [
    { kind: 'stream', mediaKind: 'audio', id: 'id', url: 'studio-remote-media://preview/id' },
    'audio',
  ],
] as const)('dispatches a remote $kind preview', async (value, target) => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const closeMedia = vi.fn(async () => {})
  const container = document.createElement('div')
  const root = createRoot(container)
  vi.stubGlobal('cclinkStudio', {
    remote: {
      getStatus: async () => ({
        state: 'online',
        capabilities: { file: { preview: true, read: true, download: true } },
      }),
      preview: async () => ({ success: true, value }),
      closeMedia,
    },
  })
  try {
    await act(async () =>
      root.render(
        <RemoteFileViewer
          tab={
            {
              id: 'example',
              type: 'remote-file',
              title: 'sample',
              icon: '',
              remoteFile: {
                path: '/w/sample',
                serverId: 'm',
                workspaceId: 'w',
                workspacePath: '/w',
              },
              workspaceRef: {
                kind: 'remote',
                transport: 'codexhost',
                endpointId: 'm',
                workspaceId: 'w',
                path: '/w',
              },
            } as Tab
          }
        />,
      ),
    )
    expect(
      container.querySelectorAll('[role="toolbar"], .file-preview-toolbar, .model-viewer-toolbar'),
    ).toHaveLength(1)
    for (const action of ['下载到本机', '刷新文件树', '重新读取']) {
      expect(container.querySelectorAll('button[aria-label="' + action + '"]')).toHaveLength(1)
    }
    if (value.kind === 'stream')
      expect(container.querySelector(target)?.getAttribute('src')).toBe(value.url)
    else expect(container.textContent).toContain(target)
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
  if (value.kind === 'stream')
    expect(closeMedia).toHaveBeenCalledWith(expect.objectContaining({ id: value.id }))
})

const workspace = {
  kind: 'remote',
  transport: 'cclink',
  endpointId: 'device',
  workspaceId: 'project',
  path: '/repo',
} as const
async function checkTextTab(
  options: {
    path?: string
    transport?: 'cclink' | 'codexhost'
    line?: number
    complete?: boolean
    draft?: string
    viewOnly?: true
    writable?: boolean
    offline?: boolean
    readOnly?: boolean
    preview?: boolean
    missing?: string[]
    rendered?: unknown
    text?: string
    read?: boolean
    download?: boolean
    value?: unknown
    writeFile?: ReturnType<typeof vi.fn>
  },
  check: (
    el: HTMLElement,
    api: {
      documentPreview: ReturnType<typeof vi.fn>
      preview: ReturnType<typeof vi.fn>
      closeMedia: ReturnType<typeof vi.fn>
      download: ReturnType<typeof vi.fn>
      restoreTab: (rootPath: string) => Promise<void>
      navigate: (line: number, mode?: Tab['editorPresentation']) => Promise<void>
    },
  ) => void,
) {
  const path = options.path ?? '/repo/index.html'
  const tab: Tab = {
    id: 'text-fixture',
    type: 'remote-file',
    title: 'file',
    icon: '',
    workspaceRef: { ...workspace, transport: options.transport ?? workspace.transport },
    filePath: path,
    remoteFile: {
      path,
      workspacePath: workspace.path,
      workspaceId: workspace.workspaceId,
      serverId: workspace.endpointId,
      line: options.line,
      viewOnly: options.viewOnly,
    },
  }
  const content = options.text ?? '<html>\n<button>test</button>\n</html>'
  if (options.missing) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
  }
  const documentPreview = vi.fn(async () =>
    options.missing ? { ok: true, missing: options.missing } : { ok: false, message: '测试隔离' },
  )
  const preview = vi.fn(async ({ path }) => ({
    success: true,
    value:
      options.value ??
      (path.endsWith('.png')
        ? { kind: 'image', mimeType: 'image/png', content: 'YQ==' }
        : {
            kind: 'text',
            text: content,
            complete: options.complete ?? true,
            sha256: 'current',
            rendered: options.rendered,
          }),
  }))
  const closeMedia = vi.fn(async () => {})
  const download = vi.fn(async () => ({ success: true }))
  const local = vi.fn(),
    writeFile = vi.fn()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    fs: { stat: local, readFile: local, renderFile: local },
    remote: {
      getStatus: async () => ({
        state: options.offline ? 'offline' : 'online',
        capabilities: {
          file: {
            read: options.read ?? true,
            preview: options.preview,
            download: options.download ?? options.transport === 'codexhost',
            write: options.writable || (!!options.draft && !options.readOnly),
          },
        },
      }),
      readFile: async () => ({
        success: true,
        file: { content, complete: options.complete ?? true, sha256: 'current' },
      }),
      getDraft: async () =>
        options.draft === undefined
          ? null
          : {
              ref: workspace,
              path,
              content: options.draft,
              savedContent: 'old',
              sha256: 'previous',
            },
      saveDraft: async () => {},
      deleteDraft: async () => {},
      writeFile: options.writeFile ?? writeFile,
      documentPreview,
      preview,
      closeMedia,
      download,
    },
  })
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  try {
    await act(async () => root.render(<RemoteFileViewer tab={tab} />))
    await check(el, {
      documentPreview,
      preview,
      closeMedia,
      download,
      restoreTab: async (rootPath) => {
        await act(async () =>
          root.render(
            <RemoteFileViewer
              tab={{
                ...tab,
                workspaceRef: {
                  ...workspace,
                  transport: options.transport ?? workspace.transport,
                  path: rootPath,
                },
                remoteFile: { ...tab.remoteFile!, workspacePath: rootPath },
              }}
            />,
          ),
        )
      },
      navigate: async (line, editorPresentation) => {
        await act(async () =>
          root.render(
            <RemoteFileViewer
              tab={{ ...tab, editorPresentation, remoteFile: { ...tab.remoteFile!, line } }}
            />,
          ),
        )
      },
    })
    expect(local).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    el.remove()
    clearRemoteFileDraft(tab.id)
    vi.unstubAllGlobals()
  }
}
it.each([true, false])(
  'opens complete HTML in the isolated view with byte preview capability %s',
  async (preview) => {
    await checkTextTab({ preview }, (el, api) => {
      expect(api.documentPreview).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'open', path: '/repo/index.html', ref: workspace }),
      )
      expect(el.querySelector('script')).toBeNull()
      expect(el.textContent).toContain('查看源码')
    })
  },
)
it('shares one page bar for remote HTML and reserves an extra row only for missing assets', async () => {
  for (const missing of [[], ['styles.css', 'images/icon.svg']]) {
    await checkTextTab({ transport: 'codexhost', missing }, (el) => {
      expect(el.querySelectorAll('.page-bar')).toHaveLength(1)
      const bar = el.querySelector('.page-bar')!
      expect(bar.textContent).toContain('只读')
      expect(bar.querySelector('[title="离线网页 · 仅使用此项目中的静态资源"]')).not.toBeNull()
      expect(bar.querySelector('.page-bar-main')?.getAttribute('title')).toContain(
        '/repo/index.html',
      )
      for (const name of ['重新读取', '刷新文件树', '下载到本机'])
        expect(bar.querySelector('[aria-label="' + name + '"]')).not.toBeNull()
      const slot = el.querySelector('.document-preview-slot')!
      if (missing.length)
        expect(slot.previousElementSibling?.textContent).toBe('未加载 styles.css、images/icon.svg')
      else expect(slot.previousElementSibling).toBe(bar.parentElement)
    })
  }
})

it('does not run truncated or search-targeted HTML', async () => {
  for (const opts of [{ complete: false }, { line: 2 }])
    await checkTextTab(opts, (el, api) => {
      expect(api.documentPreview).not.toHaveBeenCalled()
      const area = el.querySelector('[role="textbox"]')!
      expect(area.getAttribute('aria-readonly')).toBe('true')
      if (opts.line) expect(area.querySelector('mark')?.textContent).toBe('<button>test</button>')
      else expect(el.textContent).toContain('已禁用执行和保存')
    })
})
it('resolves Markdown images only in this project', async () => {
  await checkTextTab(
    {
      preview: true,
      path: '/repo/doc/README.md',
      text: '![ok](../img.png)\n\n![bad](/tmp/private.png)',
    },
    (el, api) => {
      expect(api.preview.mock.calls.map(([input]) => input.path)).toEqual([
        '/repo/doc/README.md',
        '/repo/img.png',
      ])
      expect(el.querySelector('img')?.alt).toBe('ok')
      expect(el.textContent).toContain('图片引用不可用')
    },
  )
})
it('retains a changed draft without executing HTML or offering an unsafe save', async () => {
  await checkTextTab({ draft: 'unsaved' }, (el, api) => {
    expect(api.documentPreview).not.toHaveBeenCalled()
    expect(el.querySelector('[role="textbox"]')?.textContent).toBe('unsaved')
    expect(el.textContent).toContain('复制草稿')
    expect(el.textContent).toContain('版本已变化')
  })
})

it('keeps a CCLink draft available for copying if permission becomes read-only', async () => {
  await checkTextTab({ draft: 'unsaved', readOnly: true }, (el, api) => {
    expect(el.querySelector('[role="textbox"]')?.textContent).toBe('unsaved')
    expect(el.textContent).toContain('复制草稿')
    expect(api.documentPreview).not.toHaveBeenCalled()
  })
})

it('does not clear newer edits when a write completes after switching away', async () => {
  const path = '/repo/note.txt'
  const tab: Tab = {
    id: 'write-tab',
    type: 'remote-file',
    title: 'note.txt',
    icon: '',
    workspaceRef: workspace,
    filePath: path,
    remoteFile: {
      path,
      workspacePath: workspace.path,
      workspaceId: workspace.workspaceId,
      serverId: workspace.endpointId,
    },
  }
  const initial = {
    ref: workspace,
    path,
    content: 'first draft',
    savedContent: 'saved',
    sha256: 'a'.repeat(64),
  }
  let finish!: () => void
  const writeFile = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ success: true, sha256: 'b'.repeat(64) })
      }),
  )
  const previous = useCclinkStore.getState()
  useCclinkStore.setState({ createSession: vi.fn().mockResolvedValue({ id: 'session' }) })
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    remote: {
      getStatus: async () => ({
        state: 'online',
        capabilities: { file: { read: true, write: true } },
      }),
      preview: async () => ({
        success: true,
        value: { kind: 'text', text: 'saved', complete: true, sha256: initial.sha256 },
      }),
      getDraft: async () => initial,
      saveDraft: async () => {},
      deleteDraft: async () => {},
      writeFile,
    },
  })
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<RemoteFileViewer tab={tab} />))
    let pending!: Promise<boolean>
    await act(async () => {
      pending = getRemoteFileDraft(tab.id)!.save()
    })
    expect(writeFile).toHaveBeenCalledTimes(1)
    await act(async () => root.render(null))
    rememberRemoteFileDraft(tab.id, { ...initial, content: 'later edit' })
    finish()
    await pending
    expect((await restoreRemoteFileDraft(tab.id, workspace, path))?.content).toBe('later edit')
  } finally {
    await act(async () => root.unmount())
    clearRemoteFileDraft(tab.id)
    useCclinkStore.setState(previous, true)
    vi.unstubAllGlobals()
  }
})

it.each(['\n', '\r\n'])(
  'positions once, then leaves the caret alone on input (%j)',
  async (eol) => {
    const text = ['one', 'two', 'three'].join(eol)
    await checkTextTab({ writable: true, text, line: 2 }, async (el) => {
      const area = el.querySelector('textarea')!
      expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('two')
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          area,
          'one\nX\nthree',
        )
        area.setSelectionRange(5, 5)
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect([area.selectionStart, area.selectionEnd]).toEqual([5, 5])
      const draft = await restoreRemoteFileDraft('text-fixture', workspace, '/repo/index.html')
      expect(draft?.content).toBe(['one', 'X', 'three'].join(eol))
    })
  },
)

it.each([{ offline: true }, { complete: false }])(
  'lets the user recover a draft on an unavailable read %j',
  async (options) => {
    await checkTextTab({ ...options, draft: 'recover me' }, (el, api) => {
      expect(el.querySelector('[aria-readonly="true"]')?.textContent).toBe('recover me')
      expect(el.textContent).toContain('复制草稿')
      expect(el.textContent).toContain('重试')
      expect(api.documentPreview).not.toHaveBeenCalled()
    })
  },
)

it('retries after reconnect without discarding or executing the draft', async () => {
  const options = { offline: true, draft: 'unsaved' }
  await checkTextTab(options, async (el, api) => {
    options.offline = false
    const retry = Array.from(el.querySelectorAll('button')).find(
      (button) => button.textContent === '重试读取',
    )!
    await act(async () => retry.click())
    expect(api.preview).toHaveBeenCalledTimes(1)
    expect(el.querySelector('[aria-readonly="true"]')?.textContent).toBe('unsaved')
    expect(el.textContent).toContain('版本已变化')
    expect(api.documentPreview).not.toHaveBeenCalled()
  })
})

it('prioritizes a new project search hit over the previous in-file query without rereading', async () => {
  await checkTextTab({ line: 1, text: 'first\nsecond\nthird' }, async (el, api) => {
    const input = el.querySelector('input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'second',
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(el.querySelector('mark')?.textContent).toBe('second')
    await api.navigate(3)
    expect(el.querySelector('mark')?.textContent).toBe('third')
    expect(api.preview).toHaveBeenCalledTimes(1)
    expect(api.documentPreview).not.toHaveBeenCalled()
  })
})

it.each([true, false])(
  'navigates source matches in both directions without submitting IME input (writable=%s)',
  async (writable) => {
    await checkTextTab(
      { writable, path: '/repo/test.txt', text: 'Alpha\r\nALPHA\r\nalpha' },
      async (el) => {
        expect(el.querySelectorAll('.page-bar')).toHaveLength(1)
        expect(el.querySelector('.remote-file-header .page-bar-find')).not.toBeNull()
        const input = el.querySelector<HTMLInputElement>('input')!
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
            input,
            'alpha',
          )
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        const count = () => el.querySelector('.page-bar-find-count')?.textContent
        const key = async (options: KeyboardEventInit) =>
          act(async () => {
            input.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...options }),
            )
          })
        expect(count()).toBe('1/3')
        await key({ isComposing: true })
        expect(count()).toBe('1/3')
        await key({ shiftKey: true })
        expect(count()).toBe('3/3')
        if (writable) expect(el.querySelector('textarea')?.selectionStart).toBe(12)
        else expect(el.querySelector('mark')?.textContent).toBe('alpha')
        await key({})
        expect(count()).toBe('1/3')
        await key({ key: 'Escape' })
        expect(el.querySelector('.page-bar-find')).toBeNull()
        await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="查找"]')!.click())
        expect(count()).toBe('1/3')
      },
    )
  },
)

it('uses document syntax, scoped images and the workbench mode selector for remote Markdown', async () => {
  await checkTextTab(
    {
      path: '/repo/docs/README.md',
      preview: true,
      text: [
        '| A | B |',
        '|---|---|',
        '| line<br>two | cell |',
        '',
        '<img src="../small.png" alt="sized" width="174">',
        '',
        'text ![inline](../inline.png) more',
        '',
        '![outside](https://example.org/never.png)',
        '',
        '![outside](file:///private/never.png)',
        '',
        '<script>window.unexpected=true</script>',
        '',
        '[link](guide.md) [outside](../../out.md)',
        '',
        '~~~ts',
        'const x = 1',
        '~~~',
      ].join('\n'),
    },
    (el, api) => {
      expect(el.querySelector<HTMLSelectElement>('.content-open-as')?.value).toBe('markdown')
      expect(el.querySelector('.tiptap-editor .tiptap')?.getAttribute('contenteditable')).toBe(
        'false',
      )
      expect(el.querySelector('td br.markdown-cell-break')).not.toBeNull()
      expect(
        el.querySelector('script, a[href], .conversation-markdown, .markdown-image-resize-handle'),
      ).toBeNull()
      expect(el.querySelector('.markdown-literal-block')?.textContent).toContain('<script>')
      expect(el.querySelector('[aria-label="复制代码块"]')).not.toBeNull()
      expect(el.querySelector<HTMLElement>('.markdown-image-sizer')?.style.width).toBe('174px')
      expect(el.querySelector('.markdown-image-node.inline img')?.getAttribute('alt')).toBe(
        'inline',
      )
      expect(
        [...el.querySelectorAll('img')].every((img) =>
          img.src.startsWith('data:image/png;base64,'),
        ),
      ).toBe(true)
      expect(api.preview.mock.calls.map(([input]) => input.path).sort()).toEqual([
        '/repo/docs/README.md',
        '/repo/inline.png',
        '/repo/small.png',
      ])
      expect(api.documentPreview).not.toHaveBeenCalled()
    },
  )
})

it.each(['codexhost', 'cclink'] as const)(
  'renders read-only Mermaid via the sandbox on %s',
  async (transport) => {
    const frameSelector = 'iframe[src*="mermaid-preview.html"]'
    await checkTextTab(
      {
        transport,
        path: '/repo/doc.md',
        preview: transport === 'codexhost',
        text: '~~~mermaid\ngraph TD\nA-->B\n~~~',
      },
      async (el) => {
        expect(el.querySelector('pre')).toBeNull()
        const frame = document.querySelector<HTMLIFrameElement>(frameSelector)!
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
        const port = {
          postMessage: vi.fn(),
          close: vi.fn(),
          onmessage: null as ((event: MessageEvent) => void) | null,
        }
        const data = { type: 'mermaid-ready', session: new URL(frame.src).hash.slice(1) }
        const ready = (source: Window | null) =>
          window.dispatchEvent(
            new MessageEvent('message', {
              source,
              origin: 'null',
              data,
              ports: [port as unknown as MessagePort],
            }),
          )
        ready(window)
        expect(port.postMessage).not.toHaveBeenCalled()
        ready(frame.contentWindow)
        expect(port.postMessage).toHaveBeenCalledExactlyOnceWith({
          id: 1,
          source: 'graph TD\nA-->B',
        })
        await act(async () =>
          port.onmessage!(
            new MessageEvent('message', {
              data: { id: 1, svg: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
            }),
          ),
        )
        expect(el.querySelector('.markdown-mermaid-image')?.getAttribute('src')).toMatch(
          /^data:image\/svg/,
        )
        expect(el.querySelector('textarea, .markdown-preview-node svg')).toBeNull()
        expect(el.querySelector('.markdown-preview-node [aria-label="复制代码块"]')).not.toBeNull()
        expect(port.close).toHaveBeenCalledOnce()
      },
    )
    expect(document.querySelector(frameSelector)).toBeNull()
  },
)

it('caps remote Markdown image requests before resolving the 25th resource', async () => {
  await checkTextTab(
    {
      path: '/repo/doc.md',
      preview: true,
      text: Array.from({ length: 25 }, (_, i) => '![](' + i + '.png)').join('\n\n'),
    },
    (el, api) => {
      expect(api.preview).toHaveBeenCalledTimes(25)
      expect(el.textContent).toContain('图片数量超限')
    },
  )
})

it('shares the HTML mode selector, hiding it for partial documents', async () => {
  for (const complete of [true, false]) {
    await checkTextTab({ complete }, (el, api) => {
      const select = el.querySelector<HTMLSelectElement>('.content-open-as')
      if (complete) {
        expect(select?.value).toBe('html')
        expect(Array.from(select!.options, (option) => option.value)).toEqual(['html', 'source'])
      } else {
        expect(select).toBeNull()
        expect(api.documentPreview).not.toHaveBeenCalled()
      }
    })
  }
})

it('keeps a Markdown draft readable when write permission is lost', async () => {
  await checkTextTab(
    { path: '/repo/a.md', text: 'old', draft: '# Draft', readOnly: true },
    (el) => {
      expect(el.querySelector('h1')?.textContent).toBe('Draft')
      expect(el.querySelector('.content-open-as')).not.toBeNull()
      expect(el.textContent).toContain('复制草稿')
      expect(el.querySelector('[contenteditable=true]')).toBeNull()
    },
  )
})

it.each([true, false])(
  'opens Markdown line hits in the body and only shows source when requested with write=%s',
  async (writable) => {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [],
    })
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => new DOMRect(),
    })
    const path = '/repo/doc.md'
    const text = '# Heading\r\nsecond\r\nthird'
    await checkTextTab({ path, text, writable, line: 2 }, async (el, api) => {
      expect(el.querySelector('.tiptap h1')?.textContent).toBe('Heading')
      expect(el.querySelector('.tiptap')?.getAttribute('contenteditable')).toBe(String(writable))
      expect(el.querySelector('.cm-content')).toBeNull()
      await api.navigate(2, 'source')
      await act(async () => {
        await import('../markdown/markdown-source-pane')
      })
      const view = EditorView.findFromDOM(el.querySelector('.cm-content')!)!
      expect(view.state.readOnly).toBe(!writable)
      expect(el.querySelector('.cm-lineNumbers')).not.toBeNull()
      expect(syntaxTree(view.state).toString()).toContain('ATXHeading1')
      expect(
        view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
      ).toBe('second')
      expect(getEditorContextSurface('text-fixture')?.getSelectionText()).toBe('second')
      await act(async () => {
        view.dispatch(view.state.replaceSelection('changed'))
      })
      expect(view.state.sliceDoc()).toBe(writable ? text.replace('second', 'changed') : text)
      if (writable)
        expect((await restoreRemoteFileDraft('text-fixture', workspace, path))?.content).toBe(
          text.replace('second', 'changed'),
        )
      await api.navigate(3, 'source')
      expect(
        view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
      ).toBe('third')
      expect(api.preview).toHaveBeenCalledOnce()
    })
  },
)

it.each([true, false])(
  'shows an SVG delivered with a text buffer with write=%s and preserves source navigation',
  async (writable) => {
    const path = '/repo/doc.svg'
    const text = '<svg/>'
    const rendered = {
      kind: 'image',
      fileName: 'doc.svg',
      path,
      mimeType: 'image/svg+xml',
      content: 'PHN2Zy8+',
    }
    await checkTextTab({ path, text, writable, rendered }, async (el, api) => {
      expect(el.querySelectorAll('[role="toolbar"]')).toHaveLength(1)
      expect(el.querySelector('.remote-file-header [aria-label="复制图片"]')).not.toBeNull()
      expect(el.querySelector('[aria-label="下载到本机"]')).toBeNull()
      expect(!!el.querySelector('.remote-file-header .page-bar-save-action')).toBe(writable)
      expect(el.querySelector('img')?.src).toContain('data:image/svg+xml')
      expect(el.querySelector<HTMLSelectElement>('.content-open-as')?.value).toBe('preview')
      await api.navigate(1)
      expect(el.querySelectorAll('[role="toolbar"]')).toHaveLength(1)
      expect(el.querySelector('[aria-label="复制图片"]')).toBeNull()
      expect(el.querySelector('img')).toBeNull()
      expect(
        writable ? el.querySelector('textarea')?.value : el.querySelector('mark')?.textContent,
      ).toBe(text)
      expect(api.preview).toHaveBeenCalledOnce()
    })
  },
)

it.each(['codexhost', 'cclink'] as const)(
  'renders KiCad sheet and board without opening an edit session on %s',
  async (transport) => {
    await checkTextTab(
      {
        transport,
        path: '/repo/demo.kicad_sch',
        text: '(kicad_sch (version 20250114) (paper "A4") (title_block (title "TestSheet")))',
      },
      (el) => {
        expect(
          Array.from(el.querySelectorAll('svg text'), (text) => text.textContent).join(''),
        ).toContain('TestSheet')
        expect(el.querySelectorAll('[role="toolbar"]')).toHaveLength(1)
        expect(el.querySelector('.remote-file-header [aria-label="放大"]')).not.toBeNull()
        expect(el.querySelector('textarea')).toBeNull()
      },
    )
    await checkTextTab(
      {
        transport,
        path: '/repo/demo.kicad_pcb',
        text: '(kicad_pcb (version 20260206) (layers (0 "F.Cu" signal) (2 "B.Cu" signal)))',
      },
      (el) => {
        expect(el.querySelectorAll('[role="toolbar"]')).toHaveLength(1)
        expect(el.querySelector('.remote-file-header [aria-label="放大"]')).not.toBeNull()
        expect(el.querySelector('canvas.pcb-base')).not.toBeNull()
        expect(el.textContent).toContain('顶层铜')
      },
    )
    await checkTextTab(
      { transport, path: '/repo/demo.kicad_pcb', text: '(kicad_pcb', complete: false },
      (el) => {
        expect(el.querySelector('canvas')).toBeNull()
        expect(el.querySelector('.content-open-as')).toBeNull()
      },
    )
  },
)

it('shows embedded image data, rejects arbitrary schemes and reuses the read-only outline and text highlights', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  await checkTextTab(
    {
      path: '/repo/test.md',
      text: '# Alpha\n\nAlpha\n\n![ok](data:image/png;base64,YQ==)\n\n![bad](data:text/html;base64,YQ==)',
    },
    async (el, api) => {
      expect(el.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,YQ==')
      expect(el.querySelectorAll('img')).toHaveLength(1)
      expect(api.preview).toHaveBeenCalledOnce()
      const click = async (title: string) =>
        act(async () => {
          Array.from(el.querySelectorAll('button'))
            .find((b) => b.textContent === title)!
            .click()
        })
      expect(el.querySelectorAll('.page-bar')).toHaveLength(1)
      expect(el.querySelector('.remote-file-header [aria-label="大纲"]')).not.toBeNull()
      expect(el.querySelector('.remote-file-header [aria-label="查找"]')).not.toBeNull()
      await click('大纲')
      expect(el.querySelector('.markdown-outline')?.textContent).toContain('Alpha')
      await click('查找')
      const input = el.querySelector<HTMLInputElement>('[aria-label="查找 Markdown 文本"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          input,
          'Alpha',
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(el.querySelectorAll('.markdown-search-match')).toHaveLength(2)
    },
  )
})

it('checks read-only Markdown in place across repeated stream resets', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const previous = useCodexHostSessionStore.getState()
  let revision = 0
  const reset = () =>
    act(async () => {
      useCodexHostSessionStore.setState({
        links: { device: 'online' },
        fileRevisions: { device: ++revision },
      })
    })
  const reply = (text: string) => ({
    success: true,
    value: { kind: 'text', text, complete: true, sha256: text, rendered: undefined },
  })
  try {
    await checkTextTab(
      { transport: 'codexhost', preview: true, path: '/repo/a.md', text: '# Alpha\n\nbody' },
      async (el, api) => {
        const click = (title: string) =>
          act(async () => {
            Array.from(el.querySelectorAll('button'))
              .find((button) => button.textContent === title)!
              .click()
          })
        await click('大纲')
        const editor = el.querySelector<HTMLElement>('.tiptap')!
        const scroller = el.querySelector<HTMLElement>('[role="document"]')!
        const outline = el.querySelector('.markdown-outline')
        expect(outline).not.toBeNull()
        scroller.scrollTop = 120
        const expectUntouched = () => {
          expect(el.querySelector('.tiptap')).toBe(editor)
          expect(el.querySelector('.tiptap h1')?.textContent).toBe('Alpha')
          expect(el.querySelector('[role="document"]')).toBe(scroller)
          expect(el.querySelector('.markdown-outline')).toBe(outline)
          expect(scroller.scrollTop).toBe(120)
          expect(el.textContent).not.toContain('正在读取远程文件')
        }
        const holdNextRead = () => {
          let finish!: (value: ReturnType<typeof reply>) => void
          api.preview.mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                finish = resolve
              }),
          )
          return (text: string) => act(async () => finish(reply(text)))
        }

        // Resets during a check merge into one follow-up, and the expired reply is not shown.
        const finishExpired = holdNextRead()
        const finishFollowUp = holdNextRead()
        await reset()
        await reset()
        await reset()
        expect(api.preview).toHaveBeenCalledTimes(2)
        expectUntouched()
        await finishExpired('# Expired')
        expect(api.preview).toHaveBeenCalledTimes(3)
        expectUntouched()
        await finishFollowUp('# Alpha\n\nbody')
        expectUntouched()

        // Failure keeps the old document; the next recovery clears the error.
        api.preview.mockRejectedValueOnce(new Error('链路中断'))
        await reset()
        expect(el.querySelector('[role="alert"]')?.textContent).toContain(
          '此前读取的内容：链路中断',
        )
        expectUntouched()
        await reset()
        expect(el.querySelector('[role="alert"]')).toBeNull()
        expectUntouched()

        // A remote change is still picked up.
        api.preview.mockResolvedValueOnce(reply('# Beta'))
        await reset()
        expect(el.querySelector('.tiptap h1')?.textContent).toBe('Beta')

        // A manual reload supersedes both the check in flight and the queued one.
        const finishStale = holdNextRead()
        await reset()
        await reset()
        api.preview.mockResolvedValueOnce(reply('# Manual'))
        const calls = api.preview.mock.calls.length
        await act(async () =>
          el.querySelector<HTMLButtonElement>('[aria-label="重新读取"]')!.click(),
        )
        await finishStale('# Stale')
        expect(api.preview).toHaveBeenCalledTimes(calls + 1)
        expect(el.querySelector('.tiptap h1')?.textContent).toBe('Manual')
      },
    )
  } finally {
    useCodexHostSessionStore.setState(previous, true)
  }
})

async function withStreamResets(run: (reset: () => Promise<void>) => Promise<void>) {
  const previous = useCodexHostSessionStore.getState()
  let revision = 0
  try {
    await run(() =>
      act(async () => {
        useCodexHostSessionStore.setState({
          links: { device: 'online' },
          fileRevisions: { device: ++revision },
        })
      }),
    )
  } finally {
    useCodexHostSessionStore.setState(previous, true)
  }
}
const textReply = (text: string) => ({
  success: true,
  value: { kind: 'text', text, complete: true, sha256: text },
})
const imageReply = (content: string) => ({
  success: true,
  value: { kind: 'image', fileName: 'a.png', mimeType: 'image/png', content },
})
const alerts = (el: HTMLElement) =>
  Array.from(el.querySelectorAll('[role="alert"]'), (alert) => alert.textContent).join('\n')

it('keeps HTML for an equivalent workspace reference but resets when the root changes', async () => {
  await checkTextTab(
    { transport: 'codexhost', missing: [], path: '/repo/sub/index.html' },
    async (el, api) => {
      const slot = el.querySelector('.document-preview-slot')
      expect(slot).not.toBeNull()
      await api.restoreTab('/repo')
      expect(api.preview).toHaveBeenCalledTimes(1)
      expect(el.querySelector('.document-preview-slot')).toBe(slot)
      await api.restoreTab('/repo/sub')
      expect(api.preview).toHaveBeenCalledTimes(2)
      expect(el.querySelector('.document-preview-slot')).not.toBe(slot)
      expect(api.preview.mock.calls.at(-1)?.[0].ref.path).toBe('/repo/sub')
    },
  )
})

it('withdraws HTML immediately on confirmed offline and reopens only after a successful read', async () => {
  const options = { transport: 'codexhost' as const, missing: [], offline: false }
  await withStreamResets(async (reset) => {
    await checkTextTab(options, async (el, api) => {
      options.offline = true
      await reset()
      expect(el.querySelector('.document-preview-slot')).toBeNull()
      expect(api.documentPreview).toHaveBeenCalledWith(expect.objectContaining({ action: 'close' }))
      options.offline = false
      api.preview.mockRejectedValueOnce(Error('读取中断'))
      await reset()
      expect(el.querySelector('.document-preview-slot')).toBeNull()
      await reset()
      expect(el.querySelector('.document-preview-slot')).not.toBeNull()
    })
  })
})

it('keeps the same interactive HTML guest across stream resets until the document changes', async () => {
  await withStreamResets(async (reset) => {
    await checkTextTab({ transport: 'codexhost', missing: [] }, async (el, api) => {
      const actions = (name: string) =>
        api.documentPreview.mock.calls.filter(([request]) => request.action === name)
      const slot = el.querySelector('.document-preview-slot')
      expect(slot).not.toBeNull()
      await reset()
      await reset()
      expect(api.preview).toHaveBeenCalledTimes(3)
      expect(actions('open')).toHaveLength(1)
      expect(actions('close')).toHaveLength(0)
      expect(el.querySelector('.document-preview-slot')).toBe(slot)

      api.preview.mockRejectedValueOnce(Error('读取中断'))
      await reset()
      expect(alerts(el)).toContain('自动核对失败')
      expect(actions('close')).toHaveLength(0)

      api.preview.mockResolvedValue(textReply('<button>updated</button>'))
      await reset()
      expect(alerts(el)).toBe('')
      expect(actions('close')).toHaveLength(1)
      expect(actions('open').at(-1)?.[0].text).toBe('<button>updated</button>')
      await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="重新读取"]')!.click())
      expect(actions('open')).toHaveLength(3)
    })
  })
})

it('reopens HTML for changed assets or a stopped guest and closes it on read revocation', async () => {
  const options = { transport: 'codexhost' as const, missing: [], read: true }
  await withStreamResets(async (reset) => {
    await checkTextTab(options, async (el, api) => {
      const openings = () =>
        api.documentPreview.mock.calls.filter(([request]) => request.action === 'open')
      const id = openings()[0]![0].id
      api.documentPreview.mockResolvedValueOnce({ ok: true, assets: 'unavailable' })
      await reset()
      expect(api.documentPreview).toHaveBeenCalledWith({ action: 'check', id, assets: true })
      expect(alerts(el)).toContain('网页引用文件核对失败')
      expect(openings()).toHaveLength(1)

      api.documentPreview.mockResolvedValueOnce({ ok: true, assets: 'changed' })
      await reset()
      expect(alerts(el)).toBe('')
      expect(openings()).toHaveLength(2)
      expect(api.documentPreview).toHaveBeenCalledWith({ action: 'close', id })

      api.documentPreview.mockResolvedValueOnce({ ok: false, message: '预览已关闭' })
      await reset()
      expect(openings()).toHaveLength(3)
      options.read = false
      await reset()
      expect(el.querySelector('.document-preview-slot')).toBeNull()
      expect(api.documentPreview).toHaveBeenCalledWith({
        action: 'close',
        id: openings()[2]![0].id,
      })
    })
  })
})

it('ignores an outdated HTML dependency check after a manual reload', async () => {
  await withStreamResets(async (reset) => {
    await checkTextTab({ transport: 'codexhost', missing: [] }, async (el, api) => {
      let finish!: () => void
      api.documentPreview.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ ok: true, assets: 'changed' })
          }),
      )
      await reset()
      await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="重新读取"]')!.click())
      const slot = el.querySelector('.document-preview-slot')
      expect(slot).not.toBeNull()
      await act(async () => finish())
      expect(el.querySelector('.document-preview-slot')).toBe(slot)
      expect(api.documentPreview.mock.calls.filter(([r]) => r.action === 'open')).toHaveLength(2)
    })
  })
})

it('makes progress and reports failures when every read is overtaken by a reset', async () => {
  await withStreamResets(async (reset) => {
    await checkTextTab(
      { transport: 'codexhost', preview: true, path: '/repo/a.md', text: '# Old' },
      async (el, api) => {
        const reads: Array<{ resolve: (value: unknown) => void; reject: (e: Error) => void }> = []
        api.preview.mockImplementation(
          () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
        )
        const heading = () => el.querySelector('.tiptap h1')?.textContent
        const settle = async (result: string | Error) => {
          await reset()
          const read = reads.shift()!
          await act(async () =>
            result instanceof Error ? read.reject(result) : read.resolve(textReply(result)),
          )
        }
        await reset()
        await settle('# One')
        expect(heading()).toBe('Old')
        await settle('# Two')
        expect(heading()).toBe('Two')
        await settle(new Error('链路中断'))
        expect(alerts(el)).toBe('')
        await settle(new Error('链路中断'))
        expect(alerts(el)).toContain('链路中断')
        expect(heading()).toBe('Two')
      },
    )
  })
})

it('keeps the text while offline but applies revoked permissions', async () => {
  const options = {
    transport: 'codexhost' as const,
    preview: true,
    path: '/repo/a.txt',
    text: 'secret',
    offline: false,
    read: true,
    download: true,
  }
  await withStreamResets(async (reset) => {
    await checkTextTab(options, async (el, api) => {
      const download = () => el.querySelector('[aria-label="下载到本机"]')
      options.offline = true
      await reset()
      expect(el.textContent).toContain('secret')
      expect(download()).not.toBeNull()
      expect(alerts(el)).toContain('自动核对失败')

      options.offline = false
      options.download = false
      api.preview.mockRejectedValueOnce(new Error('链路中断'))
      await reset()
      expect(el.textContent).toContain('secret')
      expect(download()).toBeNull()

      options.download = true
      await reset()
      expect(download()).not.toBeNull()
      expect(alerts(el)).toBe('')

      options.read = false
      await reset()
      expect(el.textContent).not.toContain('secret')
      expect(download()).toBeNull()
      expect(alerts(el)).not.toContain('此前读取的内容')
    })
  })
})

it('protects edits made during a check and keeps the draft when reading is revoked', async () => {
  const previous = useCclinkStore.getState()
  const setAgent = (status: string) =>
    act(async () =>
      useCclinkStore.setState({
        realtime: { ...previous.realtime, state: 'online' },
        servers: [{ id: 'device', status }],
      } as never),
    )
  const options = { path: '/repo/a.txt', text: 'remote', writable: true, read: true }
  try {
    await checkTextTab(options, async (el, api) => {
      let finish!: (value: unknown) => void
      api.preview.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      await setAgent('online')
      const area = el.querySelector('textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          area,
          'my draft',
        )
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => finish(textReply('newer remote')))
      expect(el.querySelector('textarea')).toBe(area)
      expect(area.value).toBe('my draft')

      options.read = false
      await setAgent('offline')
      await setAgent('online')
      expect(api.preview).toHaveBeenCalledTimes(2)
      expect(el.querySelector('[aria-readonly="true"]')?.textContent).toBe('my draft')
      expect(el.querySelector('.page-bar-save-action')).toBeNull()
      expect(el.querySelector('[aria-label="复制草稿"]')).not.toBeNull()
      const draft = await restoreRemoteFileDraft('text-fixture', workspace, options.path)
      expect(draft?.content).toBe('my draft')
    })
  } finally {
    useCclinkStore.setState(previous, true)
  }
})

it.each([true, false])(
  'lets the post-save reload supersede a queued recovery (read succeeds=%s)',
  async (success) => {
    const previous = useCclinkStore.getState()
    let finish!: () => void
    const writeFile = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: true }) // Missing sha256 forces a full read.
        }),
    )
    useCclinkStore.setState({ createSession: vi.fn().mockResolvedValue({ id: 'session' }) })
    try {
      await checkTextTab(
        { path: '/repo/a.txt', writable: true, text: 'old', writeFile },
        async (el, api) => {
          const area = el.querySelector('textarea')!
          await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
              area,
              'saved',
            )
            area.dispatchEvent(new Event('input', { bubbles: true }))
          })
          await act(async () =>
            el.querySelector<HTMLButtonElement>('.page-bar-save-action')!.click(),
          )
          expect(writeFile).toHaveBeenCalledTimes(1)
          await act(async () =>
            useCclinkStore.setState({
              realtime: { ...previous.realtime, state: 'online' },
              servers: [{ id: 'device', status: 'online' }],
            } as never),
          )
          if (success) api.preview.mockResolvedValue(textReply('saved'))
          else api.preview.mockRejectedValue(new Error('重读失败'))
          await act(async () => finish())
          expect(el.textContent).not.toContain('正在读取远程文件')
          expect(el.querySelector<HTMLButtonElement>('[aria-label="重新读取"]')?.disabled).toBe(
            false,
          )
          if (success) expect(el.querySelector('textarea')?.value).toBe('saved')
          else expect(alerts(el)).toBe('重读失败')
          expect(api.preview).toHaveBeenCalledTimes(2)
        },
      )
    } finally {
      useCclinkStore.setState(previous, true)
    }
  },
)

it('refreshes Markdown images in place when the text is unchanged', async () => {
  const text = '![a](a.png)\n\n![b](b.png)'
  await withStreamResets(async (reset) => {
    await checkTextTab(
      { transport: 'codexhost', preview: true, path: '/repo/a.md', text },
      async (el, api) => {
        const editor = el.querySelector('.tiptap')
        const image = (alt: string) => el.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)
        const first = image('a')!
        await act(async () => image('b')!.dispatchEvent(new Event('error')))
        expect(image('b')).toBeNull()

        let finish!: (value: unknown) => void
        api.preview.mockImplementation(({ path }: { path: string }) =>
          path.endsWith('a.png')
            ? new Promise((resolve) => (finish = resolve))
            : Promise.resolve(path.endsWith('b.png') ? imageReply('Yg==') : textReply(text)),
        )
        await reset()
        expect(image('b')?.src).toBe('data:image/png;base64,Yg==')
        expect(image('a')).toBe(first)
        expect(first.src).toBe('data:image/png;base64,YQ==')

        // Another check must not cancel the slow image, only read it once more afterwards.
        const requests = () =>
          api.preview.mock.calls.filter(([input]) => input.path === '/repo/a.png').length
        const before = requests()
        await reset()
        expect(requests()).toBe(before)
        await act(async () => finish(imageReply('Yw==')))
        expect(image('a')).toBe(first)
        expect(first.src).toBe('data:image/png;base64,Yw==')
        expect(requests()).toBe(before + 1)
        await act(async () => finish(imageReply('ZA==')))
        expect(first.src).toBe('data:image/png;base64,ZA==')
        expect(el.querySelector('.tiptap')).toBe(editor)
      },
    )
  })
})

it('keeps an unchanged PDF or image mounted and updates it when the bytes change', async () => {
  const pdfValue = (byte: number) => ({
    kind: 'pdf',
    fileName: 'a.pdf',
    content: new Uint8Array([1, byte]),
  })
  await withStreamResets(async (reset) => {
    const options = {
      transport: 'codexhost' as const,
      preview: true,
      path: '/repo/a.pdf',
      value: pdfValue(2) as unknown,
    }
    await checkTextTab(options, async (el) => {
      const surface = el.querySelector('.file-preview')
      expect(surface).not.toBeNull()
      const opened = pdf.opened
      options.value = pdfValue(2)
      await reset()
      expect(el.querySelector('.file-preview')).toBe(surface)
      expect(pdf.opened).toBe(opened)
      options.value = pdfValue(3)
      await reset()
      expect(pdf.opened).toBeGreaterThan(opened)
    })
  })
  await withStreamResets(async (reset) => {
    const options = {
      transport: 'codexhost' as const,
      preview: true,
      path: '/repo/a.png',
      value: imageReply('YQ==').value,
    }
    await checkTextTab(options, async (el) => {
      const image = el.querySelector('img')!
      options.value = imageReply('YQ==').value
      await reset()
      expect(el.querySelector('img')).toBe(image)
      options.value = imageReply('Yg==').value
      await reset()
      expect(el.querySelector('img')?.src).toBe('data:image/png;base64,Yg==')
    })
  })
})

it('closes a replaced stream once and keeps the current one open after a failed check', async () => {
  const stream = (id: string) => ({
    kind: 'stream',
    mediaKind: 'video',
    id,
    url: 'studio-remote-media://preview/' + id,
  })
  const options = {
    transport: 'codexhost' as const,
    preview: true,
    path: '/repo/a.mp4',
    value: stream('one'),
  }
  let closed: () => string[] = () => []
  await withStreamResets(async (reset) => {
    await checkTextTab(options, async (el, api) => {
      closed = () => api.closeMedia.mock.calls.map(([input]) => input.id)
      api.preview.mockRejectedValueOnce(new Error('链路中断'))
      await reset()
      expect(closed()).toEqual([])
      expect(el.querySelector('video')?.getAttribute('src')).toBe(stream('one').url)
      options.value = stream('two')
      await reset()
      expect(closed()).toEqual(['one'])
      expect(el.querySelector('video')?.getAttribute('src')).toBe(stream('two').url)
    })
  })
  expect(closed()).toEqual(['one', 'two'])
})

it('does not let a successful check clear a download failure', async () => {
  await withStreamResets(async (reset) => {
    await checkTextTab(
      { transport: 'codexhost', preview: true, path: '/repo/a.txt', text: 'body' },
      async (el, api) => {
        const download = () =>
          act(async () => el.querySelector<HTMLButtonElement>('[aria-label="下载到本机"]')!.click())
        api.download.mockResolvedValueOnce({ success: false, error: { message: '磁盘已满' } })
        await download()
        api.preview.mockRejectedValueOnce(new Error('链路中断'))
        await reset()
        expect(alerts(el)).toContain('磁盘已满')
        expect(alerts(el)).toContain('链路中断')
        await reset()
        expect(alerts(el)).toBe('磁盘已满')
        await download()
        expect(alerts(el)).toBe('')
      },
    )
  })
})

it('edits writable remote Markdown in place without saving or resolving a local path', async () => {
  const path = '/repo/remote.md'
  const metadata =
    '<!-- cclink-document: {"version":1,"resources":"remote.assets/manifest.json"} -->\n\n'
  const text = metadata + '# Title\n\n- [ ] Item\n'
  await checkTextTab({ text, path, writable: true }, async (el, api) => {
    expect(el.querySelector('.tiptap')?.textContent).not.toContain('cclink-document')
    await act(async () =>
      el.querySelector<HTMLInputElement>('.tiptap input[type=checkbox]')!.click(),
    )
    expect((await restoreRemoteFileDraft('text-fixture', workspace, path))?.content).toBe(
      text.replace('[ ]', '[x]'),
    )
    await api.navigate(3)
    expect(el.querySelector<HTMLInputElement>('.tiptap input[type=checkbox]')?.checked).toBe(true)
    expect(el.querySelector('.cm-content')).toBeNull()
  })
})

it('opens a view-only project document without loading a writable CCLink draft', async () => {
  await checkTextTab(
    {
      path: '/repo/product/x/node.yaml',
      text: 'id: x',
      draft: 'draft',
      writable: true,
      viewOnly: true,
    },
    (el) => {
      expect(el.querySelector('[role="textbox"]')?.textContent).toContain('id: x')
      expect(el.querySelector('textarea')).toBeNull()
      expect(el.textContent).not.toContain('复制草稿')
    },
  )
})
