// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { runScopeHandlers } from '@codemirror/view'
import { createMarkdownCommands } from '../../bootstrap/commands/markdown-commands'
import { useTabStore } from '../../stores/tab-store'
import { useEditorStore } from '../../stores/editor-store'
import { getEditorContextSurface } from '../context-actions/editor-context-surface'
import { MarkdownOutline, outlineHeadings } from './markdown-outline'
import { MarkdownSourcePane } from './markdown-source-pane'
import {
  richReadingLine,
  revealReadingLine,
  leaveMarkdownView,
  takeMarkdownLine,
} from './markdown-reading-position'

// CodeMirror resolves Mod from navigator.platform when its module is first loaded.
vi.hoisted(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
})

beforeEach(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => rect(0, 16),
  })
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})
function rect(top: number, height: number) {
  return {
    top,
    bottom: top + height,
    height,
    width: 200,
    left: 0,
    right: 200,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }
}
it('lists H1–H6, ignores fake headings in code and navigates repeated titles independently', async () => {
  const source = '# 章\n\n```md\n# 伪标题\n```\n\n###### 章'
  const editor = new Editor({ extensions: [StarterKit, Markdown] })
  editor.commands.setContent(source, { contentType: 'markdown' })
  const container = document.createElement('div')
  container.append(editor.view.dom)
  container.getBoundingClientRect = () => rect(0, 100)
  Array.from(editor.view.dom.children).forEach((el, i) => {
    el.getBoundingClientRect = () => rect(i * 100 - container.scrollTop, 100)
  })
  const headings = outlineHeadings(editor.state.doc)
  expect(headings.map((h) => h.level)).toEqual([1, 6])
  const host = document.createElement('div'),
    root = createRoot(host)
  await act(async () =>
    root.render(<MarkdownOutline editor={editor} container={container} doc={editor.state.doc} />),
  )
  await act(async () => {
    await new Promise(requestAnimationFrame)
  })
  const buttons = host.querySelectorAll('button')
  expect(buttons[0].getAttribute('aria-current')).toBe('location')
  await act(async () => buttons[1].click())
  expect(container.scrollTop).toBe(200)
  expect(buttons[1].getAttribute('aria-current')).toBe('location')
  expect(richReadingLine(container, editor.view.dom, source)).toBe(7)
  revealReadingLine(container, editor.view.dom, source, 4)
  expect(richReadingLine(container, editor.view.dom, source)).toBe(4)
  leaveMarkdownView('tab:file', 'rich', 4)
  expect(takeMarkdownLine('other:file', 'source')).toBeUndefined()
  expect(takeMarkdownLine('tab:file', 'source')).toBe(4)
  expect(takeMarkdownLine('tab:file', 'source')).toBeUndefined()
  await act(async () => root.unmount())
  editor.destroy()
})

it('keeps its observer across prose edits and measures a burst of scrolls in one frame', async () => {
  const editor = new Editor({ extensions: [StarterKit, Markdown] })
  editor.commands.setContent('# A\n\nparagraph\n\n## B', { contentType: 'markdown' })
  const observe = vi.spyOn(ResizeObserver.prototype, 'observe')
  const container = document.createElement('div')
  container.append(editor.view.dom)
  const measure = vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(rect(0, 100))
  const root = createRoot(document.createElement('div'))
  const render = () =>
    root.render(<MarkdownOutline editor={editor} container={container} doc={editor.state.doc} />)
  await act(async () => render())
  await act(async () => {
    await new Promise(requestAnimationFrame)
  })
  measure.mockClear()
  const count = observe.mock.calls.length
  await act(async () => {
    editor.commands.insertContentAt(6, '中')
    render()
    container.dispatchEvent(new Event('scroll'))
    container.dispatchEvent(new Event('scroll'))
  })
  await act(async () => {
    await new Promise(requestAnimationFrame)
  })
  expect(observe).toHaveBeenCalledTimes(count)
  expect(measure).toHaveBeenCalledTimes(1)
  await act(async () => root.unmount())
  observe.mockRestore()
  editor.destroy()
})

describe('Markdown source pane', () => {
  it('registers search/save, highlights Markdown, edits via keyboard and mirrors the dirty buffer', async () => {
    const path = 'virtual:source-pane'
    useEditorStore.getState().initVirtualFile(path, '# heading\nbody')
    const save = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () =>
      root.render(<MarkdownSourcePane tabId="source-test" filePath={path} onSave={save} />),
    )
    const view = EditorView.findFromDOM(host.querySelector('.cm-content')!)!
    const surface = getEditorContextSurface('source-test')!
    expect(host.querySelector('.cm-lineNumbers')).not.toBeNull()
    expect(syntaxTree(view.state).toString()).toContain('ATXHeading1')
    expect(syntaxTree(view.state).toString()).not.toContain('ATXHeading2')
    useTabStore.setState({
      tabs: [{ id: 'source-test', type: 'editor', title: 'source', icon: '' }],
      activeTabId: 'source-test',
    })
    const commands = createMarkdownCommands()
    expect(
      commands.find((c) => c.id === 'markdown.undo')?.enabled?.({ source: 'shortcut' }),
    ).toMatchObject({ enabled: false })
    for (const [action, result] of [
      ['bold', '**body**'],
      ['italic', '*body*'],
      ['link', '[body](https://)'],
    ]) {
      view.dispatch({ selection: { anchor: 10, head: 14 } })
      const command = commands.find((c) => c.id === 'markdown.' + action)!
      expect(command.enabled?.({ source: 'palette' })).toMatchObject({ enabled: true })
      await act(async () => {
        await command.action({ source: 'palette' })
      })
      expect(useEditorStore.getState().files[path]?.currentContent).toBe('# heading\n' + result)
      await act(async () => {
        useEditorStore.getState().updateContent(path, '# heading\nbody')
      })
    }
    view.dispatch({ selection: { anchor: 10 } })
    await act(async () => {
      runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Tab' }), 'editor')
    })
    expect(view.state.doc.line(2).text).toMatch(/^\s+body$/)
    expect(useEditorStore.getState().files[path]?.dirty).toBe(true)
    surface.openFind()
    expect(host.querySelector('.cm-search')).not.toBeNull()
    const input = host.querySelector<HTMLInputElement>('[aria-label="查找源码文本"]')!
    input.value = 'body'
    input.dispatchEvent(new Event('input'))
    expect(host.querySelector('.markdown-find-count')?.textContent).toBe('1/1')
    expect(surface.getSelectionText()).toBe('body')
    input.value = 'absent'
    input.dispatchEvent(new Event('input'))
    expect(host.querySelector('.markdown-find-count')?.textContent).toBe('无结果')
    surface.closeFind()
    surface.selectAll()
    expect(surface.getSelectionTarget?.()?.range?.endLine).toBe(2)
    await surface.save?.()
    expect(save).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
    expect(getEditorContextSurface('source-test')).toBeNull()
  })
})
