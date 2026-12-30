// @vitest-environment jsdom
import { parseMessageParts } from '@shared/message-parts'
import { getRendererDiagnosticLogSnapshot } from '../../features/diagnostics/renderer-diagnostic-log'
import React, { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { CellSelection } from '@tiptap/pm/tables'
import { syntaxTree } from '@codemirror/language'
import { undoDepth, redoDepth } from '@tiptap/pm/history'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { createWorkbenchCommands } from '../../bootstrap/commands/workbench-commands'
import { startMarkdownAutosave } from '../../features/markdown/markdown-autosave'
import type { Editor } from '@tiptap/core'
import { webcrypto } from 'node:crypto'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MarkdownEditor } from './MarkdownEditor'
import { WorkbenchContent } from './WorkbenchContent'
import { ReadonlyMarkdownDocument } from '../../features/markdown/markdown-document-view'
import { findSourceTextMatches } from './source-text-surface'
import { createTabContextCommands } from '../../features/context-actions/domains/tab-context-actions'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { getEditorContextSurface } from '../../features/context-actions/editor-context-surface'
import { useCommandStore } from '../../stores/command-store'
import { useEditorStore } from '../../stores/editor-store'
import { createMarkdownCommands } from '../../bootstrap/commands/markdown-commands'
import { useShortcutRouter } from '../../features/shortcuts/use-shortcut-router'
import { useSettingsStore } from '../../stores/settings-store'
import { createEditorContextCommands } from '../../features/context-actions/domains/editor-context-actions'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'

// Xterm measures a canvas on import. Terminal tabs are outside these editor tests.
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))
vi.mock('./PdfPreview', () => ({ PdfPreview: () => null }))

const tabId = 'markdown-workbench-test'
let root: Root
let host: HTMLElement
let disk: string
const save = vi.fn(async ({ filePath, content }: { filePath: string; content: string }) => {
  disk = content
  return { status: 'saved', snapshot: { path: filePath, content, hash: 'saved', modifiedAt: 2 } }
})

function sideComposer(id: string) {
  const side = document.body.appendChild(document.createElement('div'))
  side.className = 'agent-side-shell'
  side.innerHTML = `<div class="agent-panel agent-panel-side"><div data-agent-landmark="composer" data-agent-command-conversation="${id}"><textarea class="agent-input"></textarea></div></div>`
  return side
}

function ActiveWorkbench() {
  useShortcutRouter()
  const activeTab = useTabStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId))
  return (
    <WorkbenchContent
      activeTab={activeTab}
      contentRef={useRef(null)}
      isBrowserTab={false}
      showBrowserNewTab={false}
      browserNavigation={null}
      onOpenBrowserUrl={vi.fn()}
      onOpenBrowserAccount={vi.fn()}
      onAddBrowserAccount={vi.fn()}
      onRetryBrowserNavigation={vi.fn()}
      onCancelBrowserNavigation={vi.fn()}
    />
  )
}

async function mount(filePath: string, editorPresentation?: 'source') {
  useTabStore.setState({
    activeTabId: tabId,
    tabs: [{ id: tabId, filePath, type: 'editor', title: filePath, icon: '', editorPresentation }],
  })
  await act(async () =>
    root.render(
      <React.StrictMode>
        <ActiveWorkbench />
      </React.StrictMode>,
    ),
  )
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null })
  save.mockClear()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('cclinkStudio', {
    browser: {},
    fs: {
      readTextDocument: async (path: string) => ({
        path,
        content: disk,
        hash: 'opened',
        modifiedAt: 1,
      }),
      saveTextDocument: save,
      inspectMarkdownDocument: async () => ({ warnings: [] }),
      watchDir: async () => () => {},
    },
    editor: { onReadRequest: () => () => {} },
  })
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(0, 0, 200, 16),
  })
  useCommandStore
    .getState()
    .registerCommands([...createTabContextCommands(), ...createMarkdownCommands()])
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useEditorStore.setState({ files: {}, markdownViewStates: {} })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('carries the visible paragraph through both workbench mode buttons and saves composed source text', async () => {
  const path = '/notes/reading.MARKDOWN'
  disk = Array.from({ length: 40 }, (_, i) => '第' + (i + 1) + '段').join('\n\n')
  // Give jsdom predictable paragraph heights. CodeMirror also needs a measured first visible line.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const parent = this.parentElement
    if (parent?.classList.contains('tiptap')) {
      const index = Array.from(parent.children).indexOf(this)
      return new DOMRect(0, index * 30 - this.closest('.tiptap-editor')!.scrollTop, 300, 30)
    }
    return new DOMRect(0, 0, 300, 100)
  })
  const scrollSource = vi.spyOn(EditorView, 'scrollIntoView')
  await mount(path)
  const rich = host.querySelector<HTMLElement>('.tiptap-editor')!
  expect(rich.querySelectorAll('p')).toHaveLength(40)
  rich.scrollTop = 300
  const toggle = () => host.querySelector<HTMLButtonElement>('.markdown-mode-toggle')!
  expect(toggle().textContent).toBe('切到源码')
  await act(async () => toggle().click())
  await act(async () => {
    await import('../../features/markdown/markdown-source-pane')
  })
  await vi.waitFor(() => expect(host.querySelector('.cm-lineNumbers')).not.toBeNull())
  const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
  await vi.waitFor(() =>
    expect(scrollSource).toHaveBeenCalledWith(view.state.doc.line(21).from, {
      y: 'start',
      yMargin: 0,
    }),
  )
  expect(host.querySelector('textarea.source-text-area')).toBeNull()
  expect(useEditorStore.getState().files[path].dirty).toBe(false)

  // Exercise CodeMirror's contenteditable mutation observer and composition event path.
  const line = view.contentDOM.querySelector('.cm-line')!
  const first = line.firstChild as Text
  await act(async () => {
    view.focus()
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    first.appendData('中文')
    view.contentDOM.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: '中文' }),
    )
  })
  await vi.waitFor(() =>
    expect(useEditorStore.getState().files[path].currentContent).toBe(
      disk.replace('第1段', '第1段中文'),
    ),
  )
  expect(EditorView.findFromDOM(view.contentDOM)).toBe(view)
  expect(useTabStore.getState().tabs[0].dirty).toBe(true)
  const surface = getEditorContextSurface(tabId)!
  surface.openFind()
  expect(host.querySelector('[aria-label="查找源码文本"]')).not.toBeNull()
  surface.closeFind()
  await act(async () => host.querySelector<HTMLButtonElement>('[title="保存"]')!.click())
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      filePath: path,
      expectedHash: 'opened',
      content: view.state.sliceDoc(),
    }),
  )
  expect(useTabStore.getState().tabs[0].dirty).toBe(false)

  vi.spyOn(view, 'lineBlockAtHeight').mockReturnValue(
    view.lineBlockAt(view.state.doc.line(41).from),
  )
  expect(toggle().textContent).toBe('切到正文')
  await act(async () => toggle().click())
  await vi.waitFor(() => expect(host.querySelector('.tiptap-editor')?.scrollTop).toBe(600))
  expect(host.querySelector('.tiptap p')?.textContent).toBe('第1段中文')
})

it('keeps an unsaved keyboard edit and its selection target when switching a .md tab', async () => {
  const settings = useSettingsStore.getState().settings
  useSettingsStore.setState({
    settings: {
      ...settings,
      keybindingOverrides: [
        { commandId: 'markdown.bold', bindings: [{ code: 'KeyQ', modifiers: ['primary'] }] },
      ],
    },
  })
  const path = '/notes/draft.md'
  disk = '# 标题\n\n草稿'
  await mount(path, 'source')
  await vi.waitFor(() => expect(host.querySelector('.cm-content')).not.toBeNull())
  const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
  expect(syntaxTree(view.state).toString()).toContain('ATXHeading1')
  const line = view.state.doc.line(3)
  view.dispatch({ selection: { anchor: line.from, head: line.to } })
  await act(async () => {
    view.focus()
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'b',
        code: 'KeyB',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(view.state.sliceDoc()).toBe(disk)
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'q',
        code: 'KeyQ',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  expect(view.state.sliceDoc()).toBe('# 标题\n\n**草稿**')
  await act(async () => {
    view.contentDOM.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
  })
  expect(useContextMenuStore.getState().target).toMatchObject({
    tabId,
    filePath: path,
    editorKind: 'source',
    dirty: true,
    range: { startLine: 3, endLine: 3, selectedText: '草稿' },
  })
  await act(async () => {
    useContextMenuStore.getState().hide('execute')
    host.querySelector<HTMLButtonElement>('.markdown-mode-toggle')!.click()
  })
  expect(host.querySelector('.tiptap strong')?.textContent).toBe('草稿')
  expect(useTabStore.getState().tabs[0].dirty).toBe(true)
  expect(save).not.toHaveBeenCalled()
  await act(async () => useSettingsStore.setState({ settings }))
})

it.each([
  { source: '质能方程 $E=mc^2$ 结束', kind: 'inlineMath', selected: '$E=mc^2$' },
  { source: '$$\na+b\n$$', kind: 'displayMath', selected: '$$\na+b\n$$' },
  {
    source: '```mermaid\ngraph TD\n  A --> B\n```',
    kind: 'codeBlock',
    selected: '```mermaid\ngraph TD\n  A --> B\n```',
  },
])(
  'retains $kind through native copy/cut, menu cut/undo/paste and the conversation command',
  async ({ source, kind, selected }) => {
    disk = source
    const path = '/notes/clipboard.md'
    vi.stubGlobal('crypto', webcrypto)
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false })
    let plain = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          plain = text
        },
        readText: async () => plain,
      },
    })
    const agent = useAgentStore.getState()
    const id = agent.activeConversationId
    const conversation = agent.conversations[id]
    useAgentStore.setState({
      conversations: {
        ...agent.conversations,
        [id]: {
          ...conversation,
          input: '',
          mountedResources: [],
          runtime: {
            ...conversation.runtime,
            workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
          },
        },
      },
    })
    const side = sideComposer(id)
    await mount(path)
    const ed = host.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
    let pos = -1
    ed.state.doc.descendants((node, at) => {
      if (node.type.name === kind) pos = at
    })
    expect(pos).toBeGreaterThanOrEqual(0)
    const select = () =>
      act(async () => {
        ed.commands.setNodeSelection(pos)
      })
    const surface = getEditorContextSurface(tabId)!
    await select()
    if (kind !== 'codeBlock')
      expect(
        ed.state.selection
          .content()
          .content.firstChild?.type.spec.leafText?.(ed.state.doc.nodeAt(pos)!),
      ).toBe(selected)
    expect(surface.getSelectionText()).toBe(selected)
    const run = async (commandId: string, shortcut = false) => {
      const command = createEditorContextCommands().find((c) => c.id === commandId)!
      const context = shortcut
        ? { source: 'shortcut' as const }
        : { source: 'context-menu' as const, target: surface.getSelectionTarget!()! }
      await act(async () => {
        await command.action(context)
      })
    }
    await run('markdown.sendSelectionToConversation', true)
    side.remove()
    expect(
      parseMessageParts(useAgentStore.getState().conversations[id].input).refs[0]?.ref,
    ).toMatchObject({
      selectedText: selected,
      sourceSnapshot: source,
    })
    const native = async (type: 'copy' | 'cut') => {
      const data = new Map<string, string>()
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: {
          clearData: () => data.clear(),
          setData: (key: string, value: string) => data.set(key, value),
        },
      })
      await act(async () => {
        ed.view.dom.dispatchEvent(event)
      })
      expect(event.defaultPrevented).toBe(true)
      return data.get('text/plain')
    }
    if (kind === 'inlineMath') {
      await act(async () => {
        ed.commands.setTextSelection({ from: 1, to: ed.state.doc.firstChild!.nodeSize - 1 })
      })
      expect(await native('copy')).toBe(source)
      expect(surface.getSelectionText()).toBe(source)
      await select()
    } else if (kind === 'codeBlock') {
      await act(async () => {
        ed.commands.setTextSelection({ from: pos + 1, to: pos + 1 + 'graph TD'.length })
      })
      expect(await native('copy')).toBe('graph TD')
      await select()
    }
    expect(await native('copy')).toBe(selected)
    expect(await native('cut')).toBe(selected)
    expect(ed.view.dom.querySelector('.markdown-preview-node')).toBeNull()
    await act(async () => {
      expect(ed.commands.undo()).toBe(true)
    })
    expect(surface.getSelectionText()).toBe(selected)
    await run('editor.copy')
    expect(plain).toBe(selected)
    await run('editor.cut')
    expect(plain).toBe(selected)
    expect(ed.view.dom.querySelector('.markdown-preview-node')).toBeNull()
    await act(async () => {
      expect(ed.commands.undo()).toBe(true)
    })
    expect(useEditorStore.getState().files[path].currentContent).toBe(source)
    if (kind === 'inlineMath') {
      await act(async () => {
        ed.commands.setTextSelection({ from: 1, to: ed.state.doc.firstChild!.nodeSize - 1 })
      })
    } else await select()
    await run('editor.cut')
    expect(plain).toBe(kind === 'inlineMath' ? source : selected)
    await run('editor.paste')
    expect(ed.view.dom.querySelectorAll('.markdown-preview-node')).toHaveLength(1)
    expect(useEditorStore.getState().files[path].currentContent).toBe(source)
    // Make the buffer dirty so the save goes through the guard and the file API.
    const suffix = kind === 'inlineMath' ? '。' : '\n\n结束'
    await act(async () => {
      ed.commands.insertContentAt(
        ed.state.doc.content.size - 1,
        kind === 'inlineMath' ? '。' : '结束',
      )
    })
    await act(async () => {
      await surface.save?.()
    })
    expect(save).toHaveBeenCalled()
    expect(disk).toBe(source + suffix)
  },
)

function richEditor(): Editor {
  return host.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
}

it.each(['workbench.save', 'keyboard', 'autosave'])(
  'synchronizes a focused preview through %s',
  async (via) => {
    const path = '/notes/focused.md'
    const original = '公式 $\\alpha$。'
    disk = original
    if (via === 'keyboard') vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await mount(path)
    const ed = richEditor()
    const previous = useSettingsStore.getState()
    await act(async () => {
      useCommandStore.getState().registerCommands(createWorkbenchCommands())
      useSettingsStore.setState({
        loading: false,
        settings: { ...previous.settings, markdownAutoSave: true },
      })
    })
    const stop = via === 'autosave' ? startMarkdownAutosave() : () => {}
    const persist = async (expected: string) => {
      await act(async () => {
        if (via === 'workbench.save')
          await createWorkbenchCommands()
            .find((c) => c.id === via)!
            .action()
        else if (via === 'keyboard') {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 's',
              code: 'KeyS',
              metaKey: true,
            }),
          )
          await vi.waitFor(() => expect(disk).toBe(expected))
        } else await vi.waitFor(() => expect(disk).toBe(expected), { timeout: 4000 })
      })
      expect(disk).toBe(expected)
      expect(useEditorStore.getState().files[path].dirty).toBe(false)
    }
    try {
      await act(async () => ed.view.dom.querySelector('button')!.click())
      const field = ed.view.dom.querySelector('input')!
      await act(async () => {
        field.value = 'x+y'
        field.dispatchEvent(new Event('input'))
      })
      await persist('公式 $x+y$。')
      expect(document.activeElement).toBe(field)
      await act(async () => {
        while (field.value) {
          field.value = field.value.slice(0, -1)
          field.dispatchEvent(new Event('input'))
        }
      })
      expect(document.activeElement).toBe(field)
      expect(ed.state.doc.firstChild!.child(1).attrs.source).toBe('\\alpha')
      await persist('公式 。')
      expect(ed.view.dom.querySelector('input')).toBeNull()
      await act(async () => {
        expect(ed.commands.undo()).toBe(true)
      })
      expect(useEditorStore.getState().files[path].currentContent).toBe(original)
    } finally {
      stop()
      await act(async () =>
        useSettingsStore.setState({ loading: previous.loading, settings: previous.settings }),
      )
    }
  },
)

it.each(['conflict banner', 'clean external change'])(
  'starts a new undo history after %s',
  async (via) => {
    const path = '/notes/reload.md'
    disk = '磁盘原文'
    const watch = vi.spyOn(window.cclinkStudio.fs, 'watchDir')
    await mount(path)
    const ed = richEditor()
    await act(async () => {
      ed.commands.insertContentAt(1, '本地')
      await getEditorContextSurface(tabId)!.save?.()
    })
    expect(undoDepth(ed.state)).toBeGreaterThan(0)
    await act(async () => {
      expect(ed.commands.undo()).toBe(true)
    })
    expect(ed.state.doc.textContent).toBe('磁盘原文')
    if (via === 'clean external change') {
      await act(async () => {
        expect(ed.commands.redo()).toBe(true)
      })
    }
    disk = '另一份外部正文'
    const onChange = watch.mock.calls.at(-1)![1]
    await act(async () => onChange({ event: 'change', filePath: path, watchId: 'markdown-test' }))
    expect(useEditorStore.getState().files[path].externalContent).toBe(
      via === 'conflict banner' ? disk : undefined,
    )
    if (via === 'conflict banner') {
      const button = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent === '重新载入',
      )!
      await act(async () => button.click())
    }
    expect(ed.state.doc.textContent).toBe(disk)
    expect([undoDepth(ed.state), redoDepth(ed.state)]).toEqual([0, 0])
    await act(async () => {
      expect(ed.commands.undo()).toBe(false)
      expect(ed.commands.redo()).toBe(false)
      ed.commands.insertContentAt(1, '新')
      expect(ed.commands.undo()).toBe(true)
    })
    expect(ed.state.doc.textContent).toBe(disk)
  },
)

it('keeps typing at the caret when a find query still matches an earlier paragraph', async () => {
  disk = '原始关键字\n\n尾部'
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  await mount('/notes/find.md')
  const ed = richEditor()
  const surface = getEditorContextSurface(tabId)!
  await act(async () => surface.openFind())
  const input = host.querySelector<HTMLInputElement>('.page-bar-find input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '关键字')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to)).toBe('关键字')
  await act(async () => {
    ed.view.focus()
    ed.commands.setTextSelection(ed.state.doc.content.size - 1)
  })
  for (const letter of ['x', 'y'])
    await act(async () => {
      ed.view.dispatch(ed.state.tr.insertText(letter))
    })
  await act(async () => {
    await surface.save!()
  })
  expect(disk).toBe('原始关键字\n\n尾部xy')
  expect(host.querySelectorAll('.markdown-search-match')).toHaveLength(1)
})

it.each([5, 3])('keeps the caret when a mounted range on line %i is stale', async (line) => {
  const path = '/notes/range.md'
  disk = '开头\n\n结尾'
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  await mount(path)
  const ed = richEditor()
  const { openFileRangeResource } = await import('../../features/markdown/markdown-navigation')
  vi.spyOn(window, 'requestAnimationFrame').mockImplementationOnce((fn) => {
    fn(0)
    return 1
  })
  await act(async () => {
    ed.commands.setTextSelection(1)
    openFileRangeResource({
      id: 'range',
      kind: 'file-range',
      label: '段落',
      ref: {
        type: 'file-range',
        path,
        format: 'markdown',
        startLine: line,
        endLine: line,
        selectedText: '过期片段',
        sourceSnapshot: '过期片段',
      },
    })
  })
  await act(async () => {
    ed.view.dispatch(ed.state.tr.insertText('补充'))
  })
  await act(async () => {
    await getEditorContextSurface(tabId)!.save!()
  })
  expect(disk).toBe('补充开头\n\n结尾')
})

it('starts a fresh editor when a different tab takes over the same path on Save As', async () => {
  const path = '/notes/target.md'
  disk = '目标旧版'
  await mount(path)
  const before = richEditor()
  disk = '另存的副本'
  await act(async () => {
    useEditorStore.getState().closeFile(path)
    useEditorStore.getState().initVirtualFile('virtual:copy', disk)
    useEditorStore.getState().relocateMarkdownFile('virtual:copy', path, {
      path,
      hash: 'copy',
      size: 10,
      modifiedAt: 2,
      content: disk,
    })
    useTabStore.setState({
      tabs: [{ id: 'copy', type: 'editor', filePath: path, title: 'target.md', icon: '' }],
      activeTabId: 'copy',
    })
  })
  const after = richEditor()
  expect(after).not.toBe(before)
  expect(after.state.doc.textContent).toBe(disk)
  await act(async () => {
    after.commands.insertContentAt(1, '新')
  })
  await act(async () => {
    await getEditorContextSurface('copy')!.save!()
  })
  expect(disk).toBe('新另存的副本')
})

async function delayedImagePaste() {
  const path = '/notes/import.md'
  disk = '开头\n\n重要说明'
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  let finish!: () => void
  let fail!: (reason: Error) => void
  const pending = new Promise<{ path: string; relativePath: string }>((resolve, reject) => {
    finish = () =>
      resolve({ path: '/notes/import.assets/a.png', relativePath: 'import.assets/a.png' })
    fail = reject
  })
  window.cclinkStudio.fs.saveDocumentAsset = vi.fn().mockReturnValue(pending)
  await mount(path)
  const ed = richEditor()
  await act(async () => {
    ed.commands.setTextSelection(1)
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(1) })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { files: [file], types: ['Files'], getData: () => '', items: [] },
    })
    ed.view.dom.dispatchEvent(event)
  })
  expect(window.cclinkStudio.fs.saveDocumentAsset).toHaveBeenCalled()
  return { ed, path, finish, fail }
}

it('keeps later selected text and inserts at the original paste position before saving', async () => {
  const { ed, finish } = await delayedImagePaste()
  let saving: Promise<boolean | void> | boolean | void
  await act(async () => {
    ed.commands.insertContentAt(1, '继续输入')
    const end = ed.state.doc.content.size - 1
    ed.commands.setTextSelection({ from: end - 4, to: end })
    saving = getEditorContextSurface(tabId)!.save!()
  })
  expect(save).not.toHaveBeenCalled()
  await act(async () => {
    finish()
    await saving
  })
  expect(disk).toBe('![a.png](import.assets/a.png)继续输入开头\n\n重要说明')
  expect(
    ed.state.selection.content().content.textBetween(0, ed.state.selection.content().content.size),
  ).toBe('重要说明')
})

it('finishes pending image imports before switching to source', async () => {
  const { ed, path, finish } = await delayedImagePaste()
  await act(async () => host.querySelector<HTMLButtonElement>('.markdown-mode-toggle')!.click())
  expect(ed.isDestroyed).toBe(false)
  await act(async () => {
    finish()
    await import('../../features/markdown/markdown-source-pane')
  })
  expect(useTabStore.getState().tabs[0].editorPresentation).toBe('source')
  expect(useEditorStore.getState().files[path].currentContent).toContain('import.assets/a.png')
})

it('waits for a pending image before treating a clean tab as safe to close', async () => {
  const { finish } = await delayedImagePaste()
  const dialog = vi.fn().mockResolvedValue({ response: 0 })
  Object.assign(window.cclinkStudio, { dialog: { showMessageBox: dialog } })
  let closing!: Promise<boolean>
  await act(async () => {
    closing = closeTabWithDraftPolicy(tabId)
  })
  expect(useTabStore.getState().tabs).toHaveLength(1)
  await act(async () => {
    finish()
    expect(await closing).toBe(true)
  })
  expect(dialog).toHaveBeenCalledOnce()
  expect(disk).toContain('import.assets/a.png')
})

it('does not report a successful save on a failed import or lock later saves', async () => {
  const { ed, path, fail } = await delayedImagePaste()
  await act(async () => {
    const saving = useEditorStore.getState().saveFile(path)
    fail(new Error('图片写入失败'))
    await expect(saving).rejects.toThrow('图片写入失败')
  })
  expect(save).not.toHaveBeenCalled()
  await act(async () => {
    ed.commands.insertContentAt(1, '新')
    await getEditorContextSurface(tabId)!.save!()
  })
  expect(disk).toBe('新开头\n\n重要说明')
})

it('rejects an excessive pasted span without replacing the selected text', async () => {
  disk = '需要保留'
  await mount('/notes/huge.md')
  const ed = richEditor()
  await act(async () => {
    ed.commands.selectAll()
    ed.view.pasteHTML(
      '<table><tr><td colspan="99999999">异常</td></tr></table>',
      new Event('paste') as ClipboardEvent,
    )
  })
  expect(ed.state.doc.textContent).toBe(disk)
})

it('expands pasted rowspan and colspan before save and keeps cell line breaks on reopen', async () => {
  disk = '开头\n\n结尾'
  await mount('/notes/table.md')
  const ed = richEditor()
  const html =
    '<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td rowspan="2">甲</td><td colspan="2">乙<br>丙</td></tr><tr><td>丁</td><td>戊</td></tr></table>'
  await act(async () => {
    ed.commands.setTextSelection(3)
    ed.view.pasteHTML(html, new Event('paste') as ClipboardEvent)
    await getEditorContextSurface(tabId)!.save?.()
  })
  const cells = () => Array.from(host.querySelectorAll('.tiptap td'), (td) => td.textContent)
  expect(cells()).toEqual(['甲', '乙丙', '', '', '丁', '戊'])
  expect(disk).toContain('乙<br>丙')
  await act(async () => {
    await mount('/notes/table-reopened.md')
  })
  expect(cells()).toEqual(['甲', '乙丙', '', '', '丁', '戊'])
  expect(richEditor().state.doc.lastChild?.textContent).toBe('结尾')
})

it.each(['menu', 'keyboard'])(
  'only cuts an unchanged image after %s clipboard success',
  async (via) => {
    const path = '/notes/cut.md'
    disk = '前文\n\n![甲](data:image/png;base64,iVBORw==)\n\n后文'
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    vi.stubGlobal('ClipboardItem', class {})
    const write = vi.fn<() => Promise<void>>()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
    await mount(path)
    const ed = richEditor()
    const original = ed.state.doc
    const cut = async (pending: Promise<void>) => {
      write.mockReturnValueOnce(pending)
      let result: void | Promise<void>
      await act(async () => {
        ed.commands.setNodeSelection(original.firstChild!.nodeSize)
        if (via === 'keyboard') {
          const event = new Event('cut', { bubbles: true, cancelable: true })
          ed.view.dom.dispatchEvent(event)
          expect(event.defaultPrevented).toBe(true)
        } else {
          result = getEditorContextSurface(tabId)!.cut()
        }
      })
      expect(write).toHaveBeenCalled()
      expect(ed.state.doc).toBe(original)
      return async () => {
        await result
      }
    }
    for (const outcome of ['reject', 'move', 'success']) {
      let resolve!: () => void
      let reject!: (error: Error) => void
      const done = await cut(
        new Promise<void>((ok, fail) => {
          resolve = ok
          reject = fail
        }),
      )
      await act(async () => {
        if (outcome === 'move') ed.commands.setTextSelection({ from: 1, to: 3 })
        if (outcome === 'reject') reject(new Error('剪贴板拒绝写入'))
        else resolve()
        await done()
      })
      if (outcome !== 'success') expect(ed.state.doc).toBe(original)
    }
    expect(ed.state.doc.textContent).toBe('前文后文')
    expect(write).toHaveBeenCalledTimes(3)
    expect(ed.getMarkdown()).not.toContain('data:image')
  },
)

it('saves typed table pipes, reopens escaped pipes and preserves adjacent cells', async () => {
  const path = '/notes/pipes.md'
  disk = '| 列一 | 列二 |\n| --- | --- |\n| 左右 | 尾部 |'
  await mount(path)
  const ed = richEditor()
  let at = -1
  ed.state.doc.descendants((node, pos) => {
    if (node.text === '左右') at = pos + 1
  })
  expect(at).toBeGreaterThan(0)
  await act(async () => {
    ed.view.dispatch(ed.state.tr.insertText('|', at))
    await getEditorContextSurface(tabId)!.save?.()
  })
  expect(disk).toContain('左\\|右')
  await mount('/notes/reopened.md')
  const reopened = richEditor()
  expect(reopened.state.doc.firstChild?.lastChild?.firstChild?.textContent).toBe('左|右')
  expect(reopened.state.doc.firstChild?.lastChild?.lastChild?.textContent).toBe('尾部')
  expect(useEditorStore.getState().files['/notes/reopened.md'].diagnostics).toEqual([])
  await act(async () => {
    reopened.view.dispatch(reopened.state.tr.insertText('|后', at + 2))
    await getEditorContextSurface(tabId)!.save?.()
  })
  expect(disk).toContain('左\\|右\\|后')
})

it.each([
  [
    '之前 <img src="a.png" alt="甲" width="208"><img src="b.png" alt="乙" width="164"> 之后',
    'inlineImage',
  ],
  ['之前 ![插图](assets/图.png "题注") 之后', 'inlineImage'],
  ['之前 ![插图](<assets/图 1).png>) 之后', 'inlineImage'],
  ['之前\n\n![插图](assets/图.png)\n\n之后', 'image'],
])(
  'restores mixed text and a Markdown image after menu cut and paste: %s',
  async (source, kind) => {
    const path = '/notes/images.md'
    disk = source
    let plain = ''
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          plain = text
        },
        readText: async () => plain,
      },
    })
    await mount(path)
    const ed = richEditor()
    const surface = getEditorContextSurface(tabId)!
    const menu = async (id: string) => {
      const command = createEditorContextCommands().find((command) => command.id === id)!
      await act(async () => {
        await command.action({ source: 'context-menu', target: surface.getSelectionTarget!()! })
      })
    }
    await act(async () => {
      ed.commands.setTextSelection({ from: 2, to: ed.state.doc.content.size - 2 })
    })
    await menu('editor.copy')
    expect(plain).toBe(source.slice(1, -1))
    await menu('editor.cut')
    expect(plain).toBe(source.slice(1, -1))
    expect(ed.state.doc.textContent).toBe('之后')
    await menu('editor.paste')
    const restored = ed.getJSON()
    expect(JSON.stringify(restored)).toContain('"type":"' + kind + '"')
    expect(useEditorStore.getState().files[path].currentContent).toBe(source)
    await act(async () => {
      ed.commands.insertContentAt(1, '新')
      await surface.save?.()
    })
    expect(disk).toBe('新' + source)
  },
)

it.each(['/notes/snippet.ts', '/notes/page.html', '/notes/old.md.txt'])(
  'retains the textarea and in-place PageBar search for %s',
  async (path) => {
    disk = 'line one\nline two'
    await mount(path)
    const area = host.querySelector<HTMLTextAreaElement>('textarea.source-text-area')!
    expect(area.value).toBe(disk)
    expect(host.querySelector('.cm-editor')).toBeNull()
    expect(host.querySelector('.markdown-mode-toggle')).toBeNull()
    expect(host.querySelector('.page-bar')).not.toBeNull()
    expect(!!host.querySelector('[title="用浏览器预览"]')).toBe(path.endsWith('.html'))
    area.setSelectionRange(5, 8)
    const surface = getEditorContextSurface(tabId)!
    expect(surface.getSelectionText()).toBe('one')
    await act(async () => surface.openFind())
    expect(host.querySelector('.page-bar-main .page-bar-find input')).not.toBeNull()
    expect(host.querySelector('.markdown-find-bar')).toBeNull()
  },
)

it('sends one local HTML preview command for the current tab and keeps CRLF on edits', async () => {
  const path = '/notes/example.html'
  disk = '<html>\r\n</html>'
  await mount(path)
  const area = host.querySelector<HTMLTextAreaElement>('textarea.source-text-area')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      '<html>\n<body/>\n</html>',
    )
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(useEditorStore.getState().files[path].currentContent).toBe('<html>\r\n<body/>\r\n</html>')
  const execute = vi
    .spyOn(useCommandStore.getState(), 'executeCommand')
    .mockResolvedValue({ ok: true })
  await act(async () => host.querySelector<HTMLButtonElement>('[title="用浏览器预览"]')!.click())
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute).toHaveBeenCalledWith('workbench.openAs.html', {
    source: 'toolbar',
    target: expect.objectContaining({ kind: 'tab', tabId, tabType: 'editor' }),
  })
})

it('matches literal text case-insensitively in findSourceTextMatches', () => {
  expect(findSourceTextMatches('a+b A+B', '')).toEqual([])
  expect(findSourceTextMatches('a+b A+B', 'a+b')).toEqual([
    { from: 0, to: 3 },
    { from: 4, to: 7 },
  ])
})

it('builds the same Tiptap document from local and scoped read-only Markdown', async () => {
  disk = [
    '# 标题',
    '',
    '**粗体** 和 $x+y$',
    '',
    '- [x] 已完成',
    '- [ ] 待办',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 一<br>二 | 三 |',
    '',
    '~~~ts',
    'const a = 1',
    '~~~',
  ].join('\n')
  await mount('/notes/compare.md')
  function documentEditor(element: HTMLElement) {
    return element.querySelector<HTMLElement & { editor: Editor }>('.tiptap-editor .tiptap')!.editor
  }
  const local = documentEditor(host)
  expect(local.isEditable).toBe(true)
  const preview = document.createElement('div')
  const other = createRoot(preview)
  try {
    await act(async () =>
      other.render(
        <ReadonlyMarkdownDocument
          source={disk}
          title="compare.md"
          resources={{ resolve: () => null, open: vi.fn(), image: vi.fn() }}
          onSource={vi.fn()}
        />,
      ),
    )
    const scoped = documentEditor(preview)
    expect(scoped.isEditable).toBe(false)
    expect(scoped.getJSON()).toEqual(local.getJSON())
    expect(preview.querySelector('td br')).not.toBeNull()
    expect(preview.querySelector('.markdown-preview-node')).not.toBeNull()
    expect(preview.querySelector('[data-type="taskList"]')).not.toBeNull()
  } finally {
    await act(async () => other.unmount())
  }
})

it('keeps a diary plan editable after a source edit and preserves its metadata, table and notes', async () => {
  const path = '/notes/plan.md'
  const meta = '---\ntitle: "周计划"  \ntags: [A, B]\n---'
  disk =
    [
      meta,
      '# 首板计划',
      '检查电流。[^1]',
      '| 日期 | 任务 |\n| --- | --- |\n| 周一 | 测试 |',
      '- [ ] 拍照',
      '[^1]: 断电后开始。',
    ].join('\n\n') + '\n'
  const original = disk
  const previous = useWorkspaceStore.getState().settingsSnapshot
  useWorkspaceStore.setState({
    settingsSnapshot: { settings: { type: 'diary' } } as NonNullable<typeof previous>,
  })
  try {
    await mount(path)
    const toggle = () => host.querySelector<HTMLButtonElement>('.markdown-mode-toggle')!
    expect(toggle().textContent).toBe('切到源码')
    expect(host.querySelector('.tiptap .markdown-footnote-reference')?.textContent).toBe('1')
    expect(host.querySelector('.markdown-footnote span')?.textContent).toBe('断电后开始。')
    expect(host.querySelector('table td')?.textContent).toBe('周一')
    expect(useEditorStore.getState().files[path].dirty).toBe(false)
    await act(async () => toggle().click())
    await vi.waitFor(() => expect(host.querySelector('.cm-content')).not.toBeNull())
    const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
    await act(async () =>
      view.dispatch({ changes: { from: disk.indexOf('首板'), insert: '本周' } }),
    )
    await act(async () => toggle().click())
    expect(host.querySelector('.tiptap[contenteditable=true] h1')?.textContent).toBe('本周首板计划')
    expect(host.querySelector('.cm-content')).toBeNull()
    expect(disk).toBe(original)
    await act(async () =>
      host.querySelector<HTMLInputElement>('.tiptap input[type=checkbox]')!.click(),
    )
    await act(async () => {
      await getEditorContextSurface(tabId)!.save!()
    })
    expect(disk).toBe(original.replace('首板', '本周首板').replace('[ ]', '[x]'))
  } finally {
    useWorkspaceStore.setState({ settingsSnapshot: previous })
  }
})

it('opens the Markdown selection menu from the keyboard without moving the caret', async () => {
  disk = '# 标题\n\n一段正文'
  vi.stubGlobal('scrollBy', vi.fn())
  await mount('/notes/keyboard.md')
  const editor = host.querySelector<HTMLElement>('.tiptap')!
  const event = new KeyboardEvent('keydown', {
    key: 'F10',
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  })
  await act(async () => {
    editor.focus()
    editor.dispatchEvent(event)
  })
  expect(event.defaultPrevented).toBe(true)
  expect(useContextMenuStore.getState().target).toMatchObject({
    kind: 'editor',
    tabId,
    editorKind: 'markdown',
  })
  expect(useContextMenuStore.getState().focusReturn).toBe(editor)
  await act(async () => useContextMenuStore.getState().hide('execute'))
})

it('maps a table in a 15-block journal without counting the trailing cursor paragraph', async () => {
  const table = '| 名称 | 进度 |\n| --- | --- |\n| 任务 | 完成 |\n| 第二项 | 待定 |'
  disk = [...Array.from({ length: 14 }, (_, i) => '## 小节' + i), table].join('\n\n')
  await mount('/notes/journal.md')
  const ed = host.querySelector<HTMLElement & { editor: Editor }>('.tiptap')!.editor
  const doc = ed.state.doc
  expect(doc.childCount).toBe(16)
  expect(doc.lastChild?.type.name).toBe('paragraph')
  expect(doc.lastChild?.content.size).toBe(0)
  let pos = -1
  doc.descendants((node, at) => {
    if (node.text === '完成') pos = at
  })
  expect(pos).toBeGreaterThan(0)
  const warnings = () =>
    getRendererDiagnosticLogSnapshot().entries.filter((e) =>
      e.message.includes('选区源码映射已降级'),
    )
  const before = warnings().length
  await act(async () => {
    ed.commands.setTextSelection({ from: pos, to: pos + 2 })
  })
  expect(getEditorContextSurface(tabId)?.getSelectionTarget?.()?.range).toMatchObject({
    selectedText: '完成',
    sourceSnapshot: table,
    startLine: 29,
    endLine: 32,
  })
  expect(warnings().slice(before)).toEqual([])
})

it('routes real journal shortcuts only to the shown editor when rules remain mounted', async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
  useTabStore.setState({
    activeTabId: tabId,
    tabs: [
      { id: tabId, type: 'project-hub', title: '项目', icon: '', hubPath: ['home', 'journal'] },
    ],
  })
  useContextMenuStore.getState().hide('outside')
  useCommandStore
    .getState()
    .registerCommands([...createWorkbenchCommands(), ...createEditorContextCommands()])
  const state = useAgentStore.getState()
  const id = state.activeConversationId
  const chat = state.conversations[id]
  useAgentStore.setState({
    conversations: {
      ...state.conversations,
      [id]: {
        ...chat,
        input: '',
        mountedResources: [],
        runtime: { ...chat.runtime, workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef },
      },
    },
  })
  const side = sideComposer(id)
  function Journal() {
    useShortcutRouter()
    return (
      <div data-workbench-content-tab={tabId}>
        <MarkdownEditor tabId="journal:/notes/doc.md" filePath="/notes/doc.md" compact />
        <div hidden>
          <MarkdownEditor
            tabId="journal-rules:/notes/rules.md"
            filePath="/notes/rules.md"
            compact
          />
        </div>
      </div>
    )
  }
  const table = '| 名称 | 状态 |\n| --- | --- |\n| 甲 | 进行中 |\n| 乙 | 完成 |'
  disk = '今日进度，今日进度\n\n' + table
  try {
    await act(async () => root.render(<Journal />))
    const ed = richEditor()
    const press = async (key: string, target: HTMLElement = ed.view.dom) => {
      const event = new KeyboardEvent('keydown', {
        key,
        code: 'Key' + key.toUpperCase(),
        bubbles: true,
        cancelable: true,
        metaKey: true,
      })
      await act(async () => {
        target.dispatchEvent(event)
      })
      expect(event.defaultPrevented).toBe(true)
    }
    await act(async () => {
      ed.view.focus()
      ed.commands.insertContentAt(5, '更新')
      ed.commands.setTextSelection({ from: 1, to: 5 })
    })
    await press('s')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/notes/doc.md' }))
    await press('l')
    await vi.waitFor(() =>
      expect(
        parseMessageParts(useAgentStore.getState().conversations[id].input).refs[0]?.ref,
      ).toMatchObject({
        path: '/notes/doc.md',
        selectedText: '今日进度',
      }),
    )
    const cells: number[] = []
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'tableCell') cells.push(pos)
    })
    expect(cells).toHaveLength(4)
    await act(async () => {
      ed.view.focus()
      ed.view.dispatch(
        ed.state.tr.setSelection(CellSelection.create(ed.state.doc, cells[0], cells[3])),
      )
    })
    const button = host.querySelector<HTMLButtonElement>(
      '.markdown-selection-toolbar button:last-child',
    )!
    expect(button.textContent).toContain('添加到会话')
    await act(async () => button.click())
    await vi.waitFor(() =>
      expect(
        parseMessageParts(useAgentStore.getState().conversations[id].input).refs[1]?.ref,
      ).toMatchObject({
        path: '/notes/doc.md',
        selectedText: '甲\n进行中\n乙\n完成',
        sourceSnapshot: table,
        startLine: 3,
        endLine: 6,
      }),
    )
    await act(async () => ed.view.focus())
    await press('f')
    expect(host.querySelector('.markdown-find-bar')?.closest('[hidden]')).toBeNull()
    const input = host.querySelector<HTMLInputElement>('.markdown-find-bar input')!
    await act(async () => {
      getEditorContextSurface('journal:/notes/doc.md')!.openFind('今日进度')
    })
    expect(host.querySelector('.markdown-find-count')?.textContent).toBe('1/2')
    await press('g', input)
    expect(host.querySelector('.markdown-find-count')?.textContent).toBe('2/2')
  } finally {
    side.remove()
  }
})
