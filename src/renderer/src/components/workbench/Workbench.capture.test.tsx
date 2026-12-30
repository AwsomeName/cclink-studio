// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { focusedWorkbenchViewport } from '@shared/workbench-viewport'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { useEditorGroupsStore } from '../../features/editor-groups/editor-groups-store'
import { createAgentConversationState } from '../../features/agent-conversations/conversation-state'
import * as attachments from '../../features/agent-conversations/image-attachments'
import { cancelImageImport } from '../../features/agent-conversations/image-import-jobs'
import { ProjectConversation, type ProjectSession } from '../agent-panel/project-conversation'
import { Workbench } from './Workbench'
import { useCommandStore } from '../../stores/command-store'
import { createAgentCommands } from '../../bootstrap/commands/agent-commands'
import { useShortcutRouter } from '../../features/shortcuts/use-shortcut-router'
import type { Tab } from '../../types'

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))
vi.mock('../../features/workspace-open/StudioHome', () => ({ StudioHome: () => null }))
vi.mock('./PdfPreview', () => ({ PdfPreview: () => null }))
vi.mock('./MarkdownEditor', () => ({ MarkdownEditor: () => null }))
vi.mock('./WorkbenchAgentConversation', () => ({
  WorkbenchAgentConversation: () => <ProjectConversation session={session} />,
}))

let session: ProjectSession
let host: HTMLElement
let root: ReturnType<typeof createRoot>
const savedUI = useUIStore.getState()
const savedWorkspace = useWorkspaceStore.getState()
const savedTabs = useTabStore.getState()
const savedWindows = useWorkbenchWindowStore.getState()
const savedGroups = useEditorGroupsStore.getState()
const observers = new Map<() => void, Element>()
const capture = vi.fn((id: string) => {
  captured.push(focusedWorkbenchViewport(id))
  return Promise.resolve('data:image/png;base64,iVBORw==')
})
const captured: (HTMLElement | null)[] = []
const button = () => host.querySelector<HTMLButtonElement>('[data-agent-action=captureActiveTab]')!
const file: Tab = { id: 'file', type: 'editor', title: 'left.md', icon: '', tabScope: 'hub:a' }

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: () => void) {}
      observe(el: Element) {
        if (el.matches('.workbench-content')) observers.set(this.callback, el)
      }
      disconnect() {
        observers.delete(this.callback)
      }
    },
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(10, 90, 400, 500),
  )
  vi.spyOn(attachments, 'importAgentImageFiles').mockResolvedValue({ attachments: [], errors: [] })
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      remoteDesktop: {
        hostTarget: async () => ({ device: null, candidates: [], reason: 'unknown' }),
      },
      window: { captureWorkbenchTab: capture, focusRenderer: async () => {} },
      browser: { capturePage: async () => null, onDownloadChanged: () => () => {} },
      workbenchWindow: { onTabDetachReleased: () => () => {} },
      reportWorkbenchBounds: vi.fn(),
    },
  })
  session = {
    title: '会话',
    context: { activeWorkspaceRef: { kind: 'global' } },
    runtime: 'local',
    variant: 'center',
    timelineKey: 'chat',
    status: { tone: 'ready', label: '就绪', detail: '' },
    diagnostics: { state: 'enabled', label: '诊断', onInvoke: vi.fn() },
    permissions: [],
    notices: [],
    timeline: [],
    input: {
      textareaRef: React.createRef(),
      available: true,
      running: false,
      value: '',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      stopCapability: { state: 'enabled' },
      toolbar: { runtime: { label: 'Codex' } },
      images: {
        scope: 'local:chat',
        items: [],
        getImages: () => [],
        accept: vi.fn(),
        onRemove: vi.fn(),
      },
    },
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  cancelImageImport('local:chat')
  useUIStore.setState(savedUI, true)
  useWorkspaceStore.setState(savedWorkspace, true)
  useTabStore.setState(savedTabs, true)
  useWorkbenchWindowStore.setState(savedWindows, true)
  useEditorGroupsStore.setState(savedGroups, true)
  capture.mockClear()
  captured.length = 0
  observers.clear()
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function split(left: Tab, right: Tab, active: Tab) {
  useTabStore.setState({ tabs: [left, right], activeTabId: active.id, tabScope: 'hub:a' })
  useEditorGroupsStore.setState({
    layouts: {
      'hub:a': { right: [right.id], other: active === left ? right.id : left.id, ratio: 0.5 },
    },
  })
}

it('keeps the left target through pointerdown and click on the right conversation capture SVG', async () => {
  const chat: Tab = {
    ...file,
    id: 'chat',
    title: '会话',
    type: 'conversation',
    conversation: {
      surface: 'workbench-tab',
      runtime: createAgentConversationState('chat').runtime,
      sessionId: 'chat',
    },
  }
  split(file, chat, file)
  await act(async () => root.render(<Workbench />))
  expect(button().closest('.editor-group')?.getAttribute('data-group-side')).toBe('right')
  expect(button().title).toBe('截取当前标签页：left.md')
  const path = button().querySelector('svg path')!
  for (const type of ['pointerdown', 'click']) {
    await act(async () => {
      path.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
    })
  }
  expect(capture).toHaveBeenCalledExactlyOnceWith('file')
  expect(captured[0]).toBe(host.querySelector('[data-group-side=left] .workbench-content'))
  expect(document.activeElement).toBe(session.input.textareaRef.current?.element)
  expect(useTabStore.getState().activeTabId).toBe('file')
  await act(async () => {
    session.input.textareaRef.current!.element.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true }),
    )
  })
  expect(useTabStore.getState().activeTabId).toBe('chat')
})

it('rebinds the side composer to the live viewport after pin, unpin and detaching the only left Tab', async () => {
  const browser: Tab = { ...file, type: 'browser', id: 'browser', title: '网页' }
  split(browser, file, file)
  session.variant = 'side'
  await act(async () =>
    root.render(
      <>
        <Workbench />
        <ProjectConversation session={session} />
      </>,
    ),
  )
  const check = async (side: string) => {
    await act(async () => {
      for (const notify of observers.keys()) notify()
    })
    const viewport = host.querySelector(`[data-group-side="${side}"] .workbench-content`)!
    expect(viewport.getAttribute('data-workbench-content-tab')).toBe('file')
    expect([...observers.values()]).toContain(viewport)
    expect(button().disabled).toBe(false)
    await act(async () => button().click())
    expect(captured.at(-1)).toBe(viewport)
  }
  await check('right')
  await act(async () => useTabStore.getState().setTabPinned('file', true))
  await check('left')
  await act(async () => useTabStore.getState().setTabPinned('file', false))
  await check('right')
  await act(async () =>
    useWorkbenchWindowStore.getState().applyPlacement({
      tabId: 'browser',
      workspaceKey: 'global',
      windowId: 'aux',
      generation: 1,
      state: 'attached',
      active: true,
    }),
  )
  await check('left')
  expect(capture).toHaveBeenCalledTimes(4)
})

it('captures through the shortcut, shows its key and explains why it cannot run', async () => {
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  const savedCommands = useCommandStore.getState()
  useCommandStore.getState().registerCommands(createAgentCommands())
  const Router = () => (useShortcutRouter(), null)
  const press = () =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyA',
          key: 'a',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
  const run = () =>
    useCommandStore.getState().executeCommand('agent.captureActiveTab', { source: 'shortcut' })
  try {
    useTabStore.setState({ tabs: [file], activeTabId: file.id, tabScope: 'hub:a' })
    session.variant = 'side'
    const render = (composer: boolean) =>
      act(async () =>
        root.render(
          <>
            <Router />
            <Workbench />
            {composer && <ProjectConversation session={session} />}
          </>,
        ),
      )
    await render(true)
    expect(button().title).toBe('截取当前标签页：left.md（⇧⌘A）')
    await press()
    expect(capture).toHaveBeenCalledExactlyOnceWith('file')
    await act(async () => useTabStore.setState({ tabs: [], activeTabId: null }))
    expect(await run()).toMatchObject({ ok: false, message: '左侧没有激活的标签页' })
    await render(false)
    expect(await run()).toMatchObject({ ok: false, message: '请先打开对话输入框' })
    expect(capture).toHaveBeenCalledTimes(1)
  } finally {
    useCommandStore.setState(savedCommands, true)
  }
})

const remote = remoteWorkspaceRef(
  { endpointId: 'mac', endpointName: '工作机', workspaceId: 'repo', path: '/repo' },
  'codexhost',
)
it.each(['hub:sales', 'host:mac'])('hides the desktop launch button in %s', async (scope) => {
  const workspaceRef = remote
  const tabScope = scope
  useWorkspaceStore.setState({ activeWorkspaceRef: workspaceRef })
  useTabStore.setState({
    tabScope,
    tabs: [{ ...file, tabScope, workspaceRef }],
    activeTabId: file.id,
  })
  await act(async () => root.render(<Workbench />))
  expect(host.querySelector('.tab-bar')).toBeTruthy()
  expect(host.querySelector('.remote-desktop-launch')).toBeNull()
})
it.each([remote, { kind: 'local' as const, path: '/repo' }])(
  'shows one desktop shortcut on an empty $kind strip and only on the right in split view',
  async (remote) => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    useTabStore.setState({ tabs: [], activeTabId: null, tabScope: undefined })
    await act(async () => root.render(<Workbench />))
    expect(host.querySelectorAll('.remote-desktop-launch')).toHaveLength(1)
    const left = { ...file, tabScope: undefined, workspaceRef: remote }
    const right = { ...left, id: 'other' }
    await act(async () => {
      useTabStore.setState({ tabs: [left, right], activeTabId: left.id })
      useEditorGroupsStore.setState({
        layouts: { [workspaceRefKey(remote)!]: { right: [right.id], other: right.id, ratio: 0.5 } },
      })
    })
    expect(host.querySelectorAll('.remote-desktop-launch')).toHaveLength(1)
    const launch = host.querySelector('[data-group-side=right] .remote-desktop-launch')!
    expect(launch.getAttribute('aria-label')).toContain(
      remote.kind === 'remote' ? '工作机' : '本机屏幕',
    )
    expect(launch.textContent).toBe('')
    expect(launch.nextElementSibling?.className).toBe('tab-strip-plus')
  },
)

it('reveals a focused asset tab and leaves the session list on a tab strip click', async () => {
  const workspaceRef = { kind: 'local' as const, path: '/repo' }
  const editor = { ...file, workspaceRef, tabScope: undefined }
  const assets: Tab = {
    ...editor,
    id: 'assets',
    title: '素材库',
    type: 'promotion',
    promotionStage: 'assets',
    workbenchLayout: 'focus',
  }
  useWorkspaceStore.setState({ activeWorkspaceRef: workspaceRef })
  useTabStore.setState({ tabs: [editor, assets], activeTabId: editor.id, tabScope: undefined })
  useUIStore.setState({ agentPanelMode: 'hidden', agentContentMode: 'list' })
  await act(async () => root.render(<Workbench />))
  expect(useUIStore.getState().agentPanelMode).toBe('hidden')
  await act(async () =>
    host.querySelector<HTMLElement>('[data-workbench-tab-id="assets"]')!.click(),
  )
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    id: assets.id,
    workbenchLayout: 'standard',
  })
  expect(useUIStore.getState()).toMatchObject({ agentPanelMode: 'right', agentContentMode: 'chat' })
})
