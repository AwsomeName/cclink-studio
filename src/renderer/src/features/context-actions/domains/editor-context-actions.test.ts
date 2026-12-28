// @vitest-environment jsdom
import { agentSendMessageInputSchema } from '@shared/ipc/agent-schema'
import { toSendResources } from '../../agent-conversations/payload'
import * as attachments from '../../agent-conversations/markdown-image-attachments'
import { mapTopLevelSelectionToSource } from '../../markdown/markdown-codec'
import { webcrypto } from 'node:crypto'
import { createWorkbenchCommands } from '../../../bootstrap/commands/workbench-commands'
import { createMarkdownCommands } from '../../../bootstrap/commands/markdown-commands'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../../stores/agent-store'
import { useUIStore } from '../../../stores/ui-store'
import { useTabStore } from '../../../stores/tab-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import type { CommandContext } from '../context-target'
import { keyChordId } from '@shared/keybindings'
import { useToastStore } from '../../../components/common/Toast'
import { createBrowserCommands } from '../../../bootstrap/commands/browser-commands'
import { resolveEffectiveKeybindings } from '../../shortcuts/keybinding-resolver'
import { selectShortcutBinding } from '../../shortcuts/use-shortcut-router'
import {
  contextActionCommands,
  contextActionContributions,
  contextActionExternalCommandIds,
} from '../context-action-catalog'
import { validateContextActionCatalog } from '../context-action-catalog-validation'
import { useDiaryCalendar } from '../../workspace-open/diary-calendar-store'
import { useDiaryRecordCaptureStore } from '../../workspace-open/diary-record-capture'
import { useDiaryNavigation } from '../../workspace-open/personal-diary-navigation'
import {
  registerEditorContextSurface,
  SEND_SELECTION_COMMAND_ID,
  type EditorContextSurface,
} from '../editor-context-surface'
import { createEditorContextCommands, RECORD_TO_HOME_COMMAND_ID } from './editor-context-actions'
import { MARKDOWN_TABLE_COMMANDS } from './markdown-table-commands'
import type { MarkdownTableTarget } from '../../markdown/markdown-table-ops'

const EMBEDDED_ID = 'today:/diary/1125_周三.md'
const SELECTED = '统一账号'

function command(id: string) {
  const found = createEditorContextCommands().find((item) => item.id === id)
  if (!found) throw new Error(`missing ${id}`)
  return found
}

function surface(): EditorContextSurface {
  return {
    getSelectionText: () => SELECTED,
    cut: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    selectAll: vi.fn(),
    openFind: vi.fn(),
    closeFind: vi.fn(),
  }
}

function selectionContext(tabId: string): CommandContext {
  const conversation =
    useAgentStore.getState().conversations[useAgentStore.getState().activeConversationId]
  const workspaceRef = conversation?.runtime.workspaceRef
  return {
    source: 'toolbar',
    target: {
      kind: 'markdown-selection',
      workspaceKey: workspaceRef ? workspaceRefKey(workspaceRef) : '',
      tabId,
      filePath: '/diary/1125_周三.md',
      range: {
        startLine: 142,
        endLine: 142,
        startColumn: 1,
        endColumn: 5,
        selectedText: SELECTED,
        sourceSnapshot: `**${SELECTED}**`,
      },
      dirty: false,
    },
  } as CommandContext
}

function embeddedOptions() {
  const element = document.body.appendChild(document.createElement('div'))
  element.dataset.workbenchContentTab = useTabStore.getState().activeTabId!
  return { embedded: true, element: () => element }
}

function openHome(): void {
  useTabStore.getState().openTab({ type: 'workspace-home', title: '我的空间', icon: '⌂' })
}

let unregister: (() => void) | null = null

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState(), true)
  useUIStore.getState().setAgentPanelMode('right')
  useTabStore.setState(useTabStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useDiaryNavigation.setState({ page: '今天', openPlanByWorkspace: {} })
  useDiaryCalendar.setState({
    days: {},
    today: '',
    month: '',
    selected: '',
  })
  useDiaryRecordCaptureStore.setState({ capture: null })
  const { activeConversationId, conversations } = useAgentStore.getState()
  const active = conversations[activeConversationId]
  useAgentStore.setState({
    conversations: {
      ...conversations,
      [activeConversationId]: {
        ...active,
        runtime: { ...active.runtime, workspaceRef: localWorkspaceRef('/diary') },
      },
    },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/diary') })
  vi.stubGlobal('crypto', webcrypto)
  document.body.innerHTML = `<div class="agent-side-shell">
    <div class="agent-panel agent-panel-side">
      <div data-agent-landmark="composer" data-agent-command-conversation="${activeConversationId}">
        <textarea class="agent-input"></textarea>
      </div>
    </div>
  </div>`
  vi.stubGlobal('requestAnimationFrame', () => 0)
})

afterEach(() => {
  document.body.replaceChildren()
  unregister?.()
  unregister = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('editor context commands on page-embedded editors', () => {
  it('routes Select All to the focused surface and never to a blurred editor', () => {
    openHome()
    const editor = surface()
    const isFocused = vi.fn(() => true)
    unregister = registerEditorContextSurface(
      EMBEDDED_ID,
      { ...editor, isFocused },
      embeddedOptions(),
    )
    const select = command('editor.selectAll')
    select.action({ source: 'shortcut' })
    select.action({ source: 'toolbar' })
    expect(editor.selectAll).toHaveBeenCalledTimes(2)
    isFocused.mockReturnValue(false)
    select.action({ source: 'shortcut' })
    expect(editor.selectAll).toHaveBeenCalledTimes(2)
    expect(() => select.action({ source: 'context-menu' })).toThrow('编辑器目标已失效')
  })

  it('copies the right-clicked picture independently of a diary text selection', async () => {
    openHome()
    const embedded = surface()
    unregister = registerEditorContextSurface(EMBEDDED_ID, embedded, embeddedOptions())
    const write = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly data: Record<string, Promise<Blob>>) {}
      },
    )
    const context: CommandContext = {
      source: 'context-menu',
      target: {
        kind: 'editor',
        editorKind: 'markdown',
        workspaceKey: '/diary',
        tabId: EMBEDDED_ID,
        filePath: '/diary/1125_周三.md',
        dirty: false,
        range: null,
        imageSrc: 'data:image/png;base64,iVBORw==',
      },
    }
    expect(command('editor.copyImage').visible?.(context)).toBe(true)
    await command('editor.copyImage').action(context)
    expect(embedded.copy).not.toHaveBeenCalled()
    expect(write).toHaveBeenCalledOnce()
    const blob = await write.mock.calls[0][0][0].data['image/png']
    expect(blob).toMatchObject({ type: 'image/png', size: 4 })
  })

  it('copies network image pixels without forwarding a URL and rejects a stale editor', async () => {
    openHome()
    const target = {
      kind: 'rendered-image' as const,
      workspaceKey: '/diary',
      tabId: EMBEDDED_ID,
      imageSrc: 'https://example.com/photo.png',
    }
    const context: CommandContext = { source: 'context-menu', target }
    const dispose = registerEditorContextSurface(EMBEDDED_ID, surface(), embeddedOptions())
    unregister = dispose
    const copyContextImage = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { window: { copyContextImage } } })
    await command('editor.copyImage').action(context)
    expect(copyContextImage).toHaveBeenCalledWith()
    copyContextImage.mockResolvedValue({ success: false })
    await expect(command('editor.copyImage').action(context)).rejects.toThrow('图片已变化')
    expect(command('editor.copyImageSource').visible?.(context)).toBe(true)
    dispose()
    await expect(command('editor.copyImage').action(context)).rejects.toThrow('编辑器操作面已销毁')
  })

  it('copies from an editor embedded in the active home page', async () => {
    openHome()
    const embedded = surface()
    unregister = registerEditorContextSurface(EMBEDDED_ID, embedded, embeddedOptions())

    await command('editor.copy').action(selectionContext(EMBEDDED_ID))
    expect(embedded.copy).toHaveBeenCalledTimes(1)
  })

  it('mounts the selection of an embedded editor on the active conversation', async () => {
    openHome()
    unregister = registerEditorContextSurface(EMBEDDED_ID, surface(), embeddedOptions())

    await command('markdown.sendSelectionToConversation').action(selectionContext(EMBEDDED_ID))

    const state = useAgentStore.getState()
    const mounted = state.conversations[state.activeConversationId]?.mountedResources ?? []
    expect(mounted).toHaveLength(1)
    expect(mounted[0]).toMatchObject({
      kind: 'file-range',
      label: '1125_周三.md:L142-L142',
      ref: { tabId: EMBEDDED_ID, startLine: 142, endLine: 142, selectedText: SELECTED },
    })
  })

  it('rejects an embedded editor once the home page is no longer the active tab', async () => {
    openHome()
    unregister = registerEditorContextSurface(EMBEDDED_ID, surface(), embeddedOptions())
    useTabStore.getState().openTab({
      type: 'agent-role',
      title: '角色配置',
      icon: '◇',
      agentRole: { roleId: 'fact-checker', version: 1 },
    })

    await expect(
      Promise.resolve().then(() => command('editor.copy').action(selectionContext(EMBEDDED_ID))),
    ).rejects.toThrow('编辑器 Tab 已切换')
  })

  it('still rejects a real editor tab that is not active', async () => {
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'a.md',
      icon: '📝',
      filePath: '/diary/a.md',
      forceNew: true,
    })
    const editorTabId = useTabStore.getState().tabs[0].id
    useTabStore.getState().openTab({
      type: 'agent-role',
      title: '角色配置',
      icon: '◇',
      agentRole: { roleId: 'fact-checker', version: 1 },
    })
    unregister = registerEditorContextSurface(editorTabId, surface())

    await expect(
      Promise.resolve().then(() => command('editor.copy').action(selectionContext(editorTabId))),
    ).rejects.toThrow('编辑器 Tab 已切换')
  })
})

describe('Markdown table context commands', () => {
  function table(overrides: Partial<MarkdownTableTarget> = {}): MarkdownTableTarget {
    return {
      headerRow: false,
      scope: 'caret',
      firstRow: 2,
      lastRow: 2,
      firstColumn: 1,
      lastColumn: 1,
      rowCount: 4,
      columnCount: 3,
      align: null,
      ...overrides,
    }
  }

  function editorContext(target: MarkdownTableTarget | null): CommandContext {
    return {
      source: 'context-menu',
      target: {
        kind: 'editor',
        workspaceKey: null,
        tabId: EMBEDDED_ID,
        filePath: '/diary/1125_周三.md',
        editorKind: 'markdown',
        range: null,
        dirty: false,
        table: target,
      },
    } as CommandContext
  }

  function visibleIds(target: MarkdownTableTarget): string[] {
    return MARKDOWN_TABLE_COMMANDS.filter((spec) =>
      command(spec.id).visible?.(editorContext(target)),
    ).map((spec) => spec.id)
  }

  it('shows table commands only inside a table', () => {
    const deleteRow = command('markdown.table.deleteRow')
    expect(deleteRow.visible?.(editorContext(null))).toBe(false)
    expect(deleteRow.visible?.(editorContext(table()))).toBe(true)
  })

  it('shows the row menu for a row grip and the column menu for a column grip', () => {
    const rowMenu = visibleIds(table({ scope: 'row' }))
    expect(rowMenu).toContain('markdown.table.moveRowUp')
    expect(rowMenu).toContain('markdown.table.duplicateRow')
    expect(rowMenu).not.toContain('markdown.table.alignCenter')
    expect(rowMenu).not.toContain('markdown.table.deleteColumn')
    const columnMenu = visibleIds(table({ scope: 'column' }))
    expect(columnMenu).toContain('markdown.table.alignCenter')
    expect(columnMenu).toContain('markdown.table.addColumnBefore')
    expect(columnMenu).not.toContain('markdown.table.deleteRow')
    expect(visibleIds(table({ scope: 'cells' }))).toEqual([
      'markdown.table.clearCells',
      'markdown.table.delete',
    ])
  })

  it('greys out header-row deletes and moves with the reason', () => {
    const header = editorContext(table({ headerRow: true, scope: 'row', firstRow: 0, lastRow: 0 }))
    expect(command('markdown.table.deleteRow').enabled?.(header)).toEqual({
      enabled: false,
      reason: 'Markdown 表格必须有表头，可删除整个表格',
    })
    expect(command('markdown.table.moveRowUp').enabled?.(header)).toMatchObject({ enabled: false })
    expect(command('markdown.table.addRowBefore').enabled?.(header)).toMatchObject({
      enabled: false,
    })
    expect(command('markdown.table.delete').enabled).toBeUndefined()
    const firstBody = editorContext(table({ scope: 'row', firstRow: 1, lastRow: 1 }))
    expect(command('markdown.table.moveRowUp').enabled?.(firstBody)).toEqual({
      enabled: false,
      reason: '已在表头下第一行',
    })
    expect(command('markdown.table.moveRowDown').enabled?.(firstBody)).toEqual({
      enabled: true,
      reason: undefined,
    })
  })

  it('checks the current column alignment', () => {
    const centered = editorContext(table({ scope: 'column', align: 'center' }))
    expect(command('markdown.table.alignCenter').checked?.(centered)).toBe(true)
    expect(command('markdown.table.alignLeft').checked?.(centered)).toBe(false)
  })

  it('runs the table action on the embedded editor surface', async () => {
    openHome()
    const runMarkdownAction = vi.fn(() => true)
    unregister = registerEditorContextSurface(
      EMBEDDED_ID,
      { ...surface(), getSelectionText: () => '', runMarkdownAction },
      embeddedOptions(),
    )
    await command('markdown.table.deleteRow').action(editorContext(table()))
    expect(runMarkdownAction).toHaveBeenCalledWith('table-delete-row')
  })
})

describe('添加到会话 from the keyboard (⌘L)', () => {
  function focusedSurface(selectedText: string | null): EditorContextSurface {
    const context = selectionContext(EMBEDDED_ID)
    const target = context.target as Extract<
      NonNullable<CommandContext['target']>,
      { kind: 'markdown-selection' }
    >
    return {
      ...surface(),
      isFocused: () => true,
      getSelectionText: () => selectedText ?? '',
      getSelectionTarget: () => ({
        kind: 'editor',
        workspaceKey: target.workspaceKey,
        tabId: EMBEDDED_ID,
        filePath: target.filePath,
        editorKind: 'markdown',
        range: selectedText ? target.range : null,
        dirty: false,
      }),
    }
  }

  function mounted() {
    const state = useAgentStore.getState()
    return state.conversations[state.activeConversationId]?.mountedResources ?? []
  }

  it('binds ⌘L in the editor scope only, leaving the browser ⌘L alone', () => {
    const send = command(SEND_SELECTION_COMMAND_ID)
    expect(send.label).toBe('添加到会话')
    expect(send.contextOnly).toBeFalsy()
    expect(send.shortcutPolicy).toEqual({
      scope: 'editor',
      inputPolicy: 'allow',
      defaultBindings: [{ code: 'KeyL', modifiers: ['primary'] }],
    })
    const commands = [...createBrowserCommands(), ...createEditorContextCommands()]
    const bindings = resolveEffectiveKeybindings(commands, [])
    const chord = keyChordId({ code: 'KeyL', modifiers: ['primary'] })
    expect(
      selectShortcutBinding(bindings, chord, new Set(['global', 'workbench', 'editor']), true)
        ?.commandId,
    ).toBe(SEND_SELECTION_COMMAND_ID)
    expect(
      selectShortcutBinding(bindings, chord, new Set(['global', 'workbench', 'browser']), true)
        ?.commandId,
    ).toBe('browser.navigate')
  })

  it('mounts the focused editor selection when the shortcut carries no target', async () => {
    openHome()
    unregister = registerEditorContextSurface(
      EMBEDDED_ID,
      focusedSurface(SELECTED),
      embeddedOptions(),
    )
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    expect(mounted()).toHaveLength(1)
    expect(mounted()[0]).toMatchObject({ label: '1125_周三.md:L142-L142' })
  })

  it('does not add the same selection twice', async () => {
    openHome()
    unregister = registerEditorContextSurface(
      EMBEDDED_ID,
      focusedSurface(SELECTED),
      embeddedOptions(),
    )
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    expect(mounted()).toHaveLength(1)
  })

  it('asks for a selection instead of sending anything when nothing is selected', async () => {
    openHome()
    unregister = registerEditorContextSurface(EMBEDDED_ID, focusedSurface(null), embeddedOptions())
    const show = vi.spyOn(useToastStore.getState(), 'show')
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    expect(mounted()).toHaveLength(0)
    expect(show).toHaveBeenCalledWith('先在编辑器里选中要添加到会话的内容', 'info')
  })
})

describe('记到主页… (diary.recordToHome) context menu visibility & capture', () => {
  const DIARY_ROOT = '/diary-space'
  const TODAY_PATH = '/diary-space/个人计划/2026/12/1213_周日.md'
  const HIST_PATH = '/diary-space/个人计划/2026/09/0916_周三.md'
  const PLAN_PATH = '/diary-space/计划/长期/商业计划.md'

  function setupDiaryWorkspace(type: 'diary' | 'general' = 'diary') {
    useWorkspaceStore.setState({
      activeWorkspaceRef: localWorkspaceRef(DIARY_ROOT),
      settingsSnapshot: {
        workspacePath: DIARY_ROOT,
        revision: 'rev-1',
        status: 'saved',
        settings: {
          version: 1,
          name: '测试日记空间',
          type,
          ...(type === 'diary'
            ? {
                diary: {
                  directory: '个人计划',
                  planDirectory: '计划',
                  timezone: 'Asia/Shanghai',
                  taskIds: [],
                },
              }
            : {}),
        },
      },
    })
    useDiaryCalendar.setState({
      days: {
        '2026-09-16': [{ path: HIST_PATH, name: '0916_周三.md' }],
        '2026-12-13': [{ path: TODAY_PATH, name: '1213_周日.md' }],
      },
      today: '2026-12-13',
      month: '2026-12',
      selected: '2026-09-16',
    })
    openHome()
  }

  function makeEditorMenuContext(options: {
    tabId: string
    filePath: string
    selectedText: string | null
    workspacePath?: string
  }): CommandContext {
    return {
      source: 'context-menu',
      target: {
        kind: 'editor',
        workspaceKey: workspaceRefKey(localWorkspaceRef(options.workspacePath ?? DIARY_ROOT)),
        tabId: options.tabId,
        filePath: options.filePath,
        editorKind: 'markdown',
        range:
          options.selectedText === null
            ? null
            : {
                startLine: 18,
                endLine: 18,
                startColumn: 1,
                endColumn: options.selectedText.length + 1,
                selectedText: options.selectedText,
                sourceSnapshot: options.selectedText,
              },
        dirty: false,
      },
    } as CommandContext
  }

  it('passes unified context-action catalog validation without orphan or duplicate entries', () => {
    const issues = validateContextActionCatalog({
      commands: contextActionCommands,
      contributions: contextActionContributions,
      externalCommandIds: contextActionExternalCommandIds,
    })
    expect(issues).toEqual([])
  })

  it('is visible ONLY in 今天 and 日记 embedded diary editors when non-empty text is selected', () => {
    setupDiaryWorkspace('diary')
    const recordCmd = command(RECORD_TO_HOME_COMMAND_ID)
    expect(recordCmd.label).toBe('记到主页…')
    expect(recordCmd.contextOnly).toBe(true)

    // 1. Visible on 今天 with selection
    useDiaryNavigation.getState().setPage('今天')
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `today:${TODAY_PATH}`,
          filePath: TODAY_PATH,
          selectedText: '正式版定在年付 98 元',
        }),
      ),
    ).toBe(true)

    // 2. Hidden on 今天 when selection is empty or whitespace-only
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `today:${TODAY_PATH}`,
          filePath: TODAY_PATH,
          selectedText: null,
        }),
      ),
    ).toBe(false)
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `today:${TODAY_PATH}`,
          filePath: TODAY_PATH,
          selectedText: '   \n  ',
        }),
      ),
    ).toBe(false)

    // 3. Visible on 日记 with selection
    useDiaryNavigation.getState().setPage('日记')
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `day:${HIST_PATH}`,
          filePath: HIST_PATH,
          selectedText: '推掉城南教培机构的 4.5 万定制外包单',
        }),
      ),
    ).toBe(true)

    // 4. Hidden on 主页 long-term plan editor & 计划 period plan editor
    useDiaryNavigation.getState().setPage('主页')
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `long-plan:${PLAN_PATH}`,
          filePath: PLAN_PATH,
          selectedText: '选中的计划内容',
        }),
      ),
    ).toBe(false)

    useDiaryNavigation.getState().setPage('计划')
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `plan:/diary-space/计划/周/2026/2026-W50.md`,
          filePath: '/diary-space/计划/周/2026/2026-W50.md',
          selectedText: '周计划内容',
        }),
      ),
    ).toBe(false)

    // 5. Hidden on a standalone workbench editor tab even when opening the exact diary file
    useDiaryNavigation.getState().setPage('今天')
    useTabStore.getState().openTab({
      type: 'editor',
      title: '1213_周日.md',
      icon: '📄',
      filePath: TODAY_PATH,
      forceNew: true,
    })
    const standaloneTabId = useTabStore.getState().activeTabId!
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: standaloneTabId,
          filePath: TODAY_PATH,
          selectedText: '正式版定在年付 98 元',
        }),
      ),
    ).toBe(false)

    // 6. Hidden in non-diary (general) workspaces
    setupDiaryWorkspace('general')
    useDiaryNavigation.getState().setPage('今天')
    expect(
      recordCmd.visible?.(
        makeEditorMenuContext({
          tabId: `today:${TODAY_PATH}`,
          filePath: TODAY_PATH,
          selectedText: '普通项目的文字',
        }),
      ),
    ).toBe(false)
  })

  it('captures the historical diary own date (from byDay), workspace, and selection snapshot', async () => {
    setupDiaryWorkspace('diary')
    useDiaryNavigation.getState().setPage('日记')
    const histTabId = `day:${HIST_PATH}`
    const focusFn = vi.fn()
    unregister = registerEditorContextSurface(
      histTabId,
      {
        ...surface(),
        focus: focusFn,
        getSelectionText: () => '推掉城南教培机构的 4.5 万定制外包单',
        getSelectionRect: () => ({ left: 310, top: 520, bottom: 546 }),
      },
      embeddedOptions(),
    )

    await command(RECORD_TO_HOME_COMMAND_ID).action(
      makeEditorMenuContext({
        tabId: histTabId,
        filePath: HIST_PATH,
        selectedText: '推掉城南教培机构的 4.5 万定制外包单',
      }),
    )

    const captured = useDiaryRecordCaptureStore.getState().capture
    expect(captured).toMatchObject({
      workspacePath: DIARY_ROOT,
      planDirectory: '计划',
      diaryDate: '2026-09-16',
      diaryFilePath: HIST_PATH,
      selectedText: '推掉城南教培机构的 4.5 万定制外包单',
      anchor: { x: 310, y: 552 },
    })
    captured?.returnFocus?.()
    expect(focusFn).toHaveBeenCalledTimes(1)
  })
})

describe('active editor ownership', () => {
  function host(type: 'workspace-home' | 'project-hub' | 'work-task') {
    useTabStore.setState({
      tabs: ['left', 'right'].map((id) => ({ id, type, title: id, icon: '' })),
      activeTabId: 'left',
    })
    const element = document.createElement('div')
    element.dataset.workbenchContentTab = 'left'
    document.body.append(element)
    return element
  }

  it.each([
    ['workspace-home', 'today'],
    ['workspace-home', 'plan'],
    ['workspace-home', 'day'],
    ['workspace-home', 'long-plan'],
    ['workspace-home', 'techdaily'],
    ['project-hub', 'journal'],
    ['project-hub', 'journal-rules'],
    ['work-task', 'work-task'],
    ['work-task', 'longterm'],
  ] as const)('routes %s / %s even after the palette takes focus', async (type, prefix) => {
    const element = host(type)
    const id = prefix + ':/diary/note.md'
    const ctx = selectionContext(id)
    const target = ctx.target!
    if (target.kind !== 'markdown-selection') throw Error()
    const editor = {
      ...surface(),
      save: vi.fn(),
      runMarkdownAction: vi.fn(() => true),
      getSelectionTarget: () => ({
        ...target,
        kind: 'editor' as const,
        editorKind: 'markdown' as const,
      }),
    }
    unregister = registerEditorContextSurface(id, editor, {
      embedded: true,
      element: () => element,
    })
    await command('editor.copy').action(ctx)
    await command('editor.paste').action(ctx)
    expect(editor.copy).toHaveBeenCalledOnce()
    expect(editor.paste).toHaveBeenCalledOnce()
    for (const id of ['workbench.save', 'workbench.find', 'markdown.bold']) {
      const action = [...createWorkbenchCommands(), ...createMarkdownCommands()].find(
        (c) => c.id === id,
      )!
      expect(action.enabled?.({ source: 'palette' })).toMatchObject({ enabled: true })
      await action.action({ source: 'palette' })
    }
    expect(editor.save).toHaveBeenCalledOnce()
    expect(editor.openFind).toHaveBeenCalledOnce()
    expect(editor.runMarkdownAction).toHaveBeenCalledWith('bold')
    document.querySelector('textarea')!.focus()
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'palette' })
    const state = useAgentStore.getState()
    expect(state.conversations[state.activeConversationId].mountedResources).toHaveLength(1)
    useTabStore.setState({ activeTabId: 'right' })
    expect(() => command('editor.copy').action(ctx)).toThrow('编辑器 Tab 已切换')
  })

  it('routes a split to its active host and refuses ambiguity when focus leaves', async () => {
    const left = host('work-task')
    const right = document.body.appendChild(document.createElement('div'))
    right.dataset.workbenchContentTab = 'right'
    const a = vi.fn()
    const b = vi.fn()
    const save = createWorkbenchCommands().find((c) => c.id === 'workbench.save')!
    unregister = registerEditorContextSurface(
      'a',
      { ...surface(), save: a },
      { embedded: true, element: () => left },
    )
    const dispose = registerEditorContextSurface(
      'b',
      { ...surface(), save: b },
      { embedded: true, element: () => right },
    )
    try {
      await save.action({ source: 'palette' })
      expect(a).toHaveBeenCalledOnce()
      expect(b).not.toHaveBeenCalled()
      useTabStore.setState({ activeTabId: 'right' })
      await save.action({ source: 'palette' })
      expect(b).toHaveBeenCalledOnce()
      const extra = registerEditorContextSurface('ambiguous', surface(), {
        embedded: true,
        element: () => right,
      })
      try {
        expect(save.enabled?.({ source: 'palette' })).toMatchObject({ enabled: false })
      } finally {
        extra()
      }
    } finally {
      dispose()
    }
  })

  it('limits text-only snapshots by UTF-8 bytes and lines', () => {
    const ctx = selectionContext(EMBEDDED_ID)
    if (ctx.target?.kind !== 'markdown-selection') throw Error()
    const target = ctx.target
    const enabled = (text: string) =>
      command(SEND_SELECTION_COMMAND_ID).enabled?.({
        ...ctx,
        target: { ...target, range: { textOnly: true, selectedText: text, sourceSnapshot: text } },
      })
    expect(enabled('中'.repeat(10922) + 'ab')).toMatchObject({ enabled: true })
    expect(enabled('中'.repeat(10923))).toMatchObject({ enabled: false })
    expect(enabled('a\n'.repeat(199) + 'a')).toMatchObject({ enabled: true })
    expect(enabled('a\n'.repeat(200) + 'a')).toMatchObject({ enabled: false })
  })

  it('never uses the last registered hidden rules editor, including after a panel switch', async () => {
    const root = host('project-hub')
    const doc = root.appendChild(document.createElement('div'))
    const rules = root.appendChild(document.createElement('div'))
    rules.hidden = true
    const save = vi.fn()
    const hiddenSave = vi.fn()
    unregister = registerEditorContextSurface(
      'doc',
      { ...surface(), save },
      { embedded: true, element: () => doc },
    )
    const dispose = registerEditorContextSurface(
      'rules',
      { ...surface(), save: hiddenSave, isFocused: () => true },
      { embedded: true, element: () => rules },
    )
    try {
      const action = createWorkbenchCommands().find((c) => c.id === 'workbench.save')!
      await action.action({ source: 'shortcut' })
      expect(save).toHaveBeenCalledOnce()
      expect(hiddenSave).not.toHaveBeenCalled()
      expect(() => command('editor.copy').action(selectionContext('rules'))).toThrow()
      doc.hidden = true
      rules.hidden = false
      await action.action({ source: 'shortcut' })
      expect(hiddenSave).toHaveBeenCalledOnce()
      doc.hidden = false
      rules.style.display = 'none'
      const pending = command(SEND_SELECTION_COMMAND_ID).action(selectionContext('doc'))
      doc.hidden = true
      await expect(pending).rejects.toThrow()
    } finally {
      dispose()
    }
  })

  it('mounts only verified text, without source coordinates or image imports', async () => {
    openHome()
    const content = '目标'
    const attach = vi.spyOn(attachments, 'attachMarkdownImages')
    const ctx = selectionContext(EMBEDDED_ID)
    if (ctx.target?.kind !== 'markdown-selection') throw Error()
    ctx.target.range = mapTopLevelSelectionToSource(
      '目标\n\n![其他](secret.png)',
      1,
      1,
      content,
      3,
    ).range!
    unregister = registerEditorContextSurface(
      EMBEDDED_ID,
      { ...surface(), getSelectionText: () => content },
      embeddedOptions(),
    )
    await command(SEND_SELECTION_COMMAND_ID).action(ctx)
    const state = useAgentStore.getState()
    const [item] = toSendResources(state.conversations[state.activeConversationId].mountedResources)
    expect(item.ref).toMatchObject({ selectedText: content, sourceSnapshot: content })
    expect(() =>
      agentSendMessageInputSchema.parse({ message: '查看选区', resources: [item] }),
    ).not.toThrow()
    expect(item.label).not.toContain(':L')
    for (const field of ['startLine', 'endLine', 'startColumn', 'endColumn', 'format'])
      expect(item.ref).not.toHaveProperty(field)
    expect(attach).not.toHaveBeenCalled()
  })

  function delayedSidePanel(
    mode: 'hidden' | 'list' | 'center',
    onRender?: (panel: HTMLElement) => void,
  ) {
    const element = host('project-hub')
    const editor = surface()
    unregister = registerEditorContextSurface('doc', editor, {
      embedded: true,
      element: () => element,
    })
    const panel = document.querySelector<HTMLElement>('.agent-side-shell')!
    // The same session may already have a visible composer in a workbench tab.
    const other = panel.cloneNode(true) as HTMLElement
    other.className = 'workbench-content'
    other.firstElementChild!.classList.replace('agent-panel-side', 'agent-panel-center')
    document.body.append(other)
    const ui = useUIStore.getState()
    if (mode === 'list') {
      ui.showAgentSessions()
      panel.firstElementChild!.setAttribute('hidden', '')
    } else {
      ui.setAgentPanelMode(mode)
      if (mode === 'hidden') useTabStore.getState().setTabLayout('left', 'focus')
      panel.remove()
    }
    let frames = 0
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const frame = ++frames
      if (frame > 100) throw new Error('unbounded frame wait')
      queueMicrotask(() => {
        const { agentPanelMode, agentContentMode } = useUIStore.getState()
        if (frame === 2 && agentPanelMode === 'right' && agentContentMode === 'chat') {
          panel.firstElementChild!.removeAttribute('hidden')
          if (!panel.isConnected) document.body.append(panel)
          onRender?.(panel)
        }
        cb(frame)
      })
      return frame
    })
    return { editor, frames: () => frames }
  }

  it.each(['hidden', 'list', 'center'] as const)(
    'reveals the side chat from %s before mounting',
    async (mode) => {
      const { activeConversationId: id } = useAgentStore.getState()
      delayedSidePanel(mode)
      await command(SEND_SELECTION_COMMAND_ID).action(selectionContext('doc'))
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentContentMode: 'chat',
        agentPanelModeSource: 'user',
      })
      if (mode === 'hidden') expect(useTabStore.getState().tabs[0].workbenchLayout).toBe('standard')
      expect(useAgentStore.getState().conversations[id].mountedResources).toMatchObject([
        { ref: { selectedText: SELECTED } },
      ])
    },
  )

  it('rejects reading mode revealed after expanding, even with an ordinary tab composer', async () => {
    const state = useAgentStore.getState()
    state.createConversation({
      hubSource: 'repo',
      runtime: state.conversations[state.activeConversationId].runtime,
    })
    delayedSidePanel('hidden', (panel) => {
      panel.innerHTML = '<div data-hub-reading="switchable"><button>编辑规则</button></div>'
    })
    await expect(
      command(SEND_SELECTION_COMMAND_ID).action(selectionContext('doc')),
    ).rejects.toThrow('编辑规则')
    for (const chat of Object.values(useAgentStore.getState().conversations))
      expect(chat.mountedResources).toHaveLength(0)
  })

  it('stops waiting if only the tab composer remains usable', async () => {
    const { frames } = delayedSidePanel('hidden', (panel) => panel.remove())
    await expect(
      command(SEND_SELECTION_COMMAND_ID).action(selectionContext('doc')),
    ).rejects.toThrow('请先在右侧打开')
    expect(frames()).toBeGreaterThanOrEqual(2)
    expect(frames()).toBeLessThanOrEqual(100)
  })

  it.each(['tab', 'workspace', 'selection', 'conversation'])(
    'rejects %s changes during reveal',
    async (change) => {
      const { editor } = delayedSidePanel('hidden', (panel) => {
        if (change === 'tab') useTabStore.setState({ activeTabId: 'right' })
        else if (change === 'workspace')
          useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/other') })
        else if (change === 'selection') editor.getSelectionText = () => '其他选区'
        else {
          const state = useAgentStore.getState()
          const next = state.createConversation({
            runtime: state.conversations[state.activeConversationId].runtime,
          })
          panel.querySelector<HTMLElement>(
            '[data-agent-landmark]',
          )!.dataset.agentCommandConversation = next
        }
      })
      await expect(
        command(SEND_SELECTION_COMMAND_ID).action(selectionContext('doc')),
      ).rejects.toThrow(/已切换|已变化/)
      for (const chat of Object.values(useAgentStore.getState().conversations))
        expect(chat.mountedResources).toHaveLength(0)
    },
  )

  it.each([
    'reading',
    'hidden',
    'collapsed',
    'different',
    'workspace',
    'destroyed',
    'selection',
    'tab',
    'conversation',
    'snapshot',
  ])('blocks %s changes while hashing', async (change) => {
    openHome()
    const editor = surface()
    unregister = registerEditorContextSurface(EMBEDDED_ID, editor, embeddedOptions())
    const state = useAgentStore.getState()
    const id = state.activeConversationId
    const reading = state.createConversation({
      hubSource: 'repo',
      runtime: state.conversations[id].runtime,
    })
    const pending = command(SEND_SELECTION_COMMAND_ID).action(selectionContext(EMBEDDED_ID))
    const panel = document.querySelector<HTMLElement>('.agent-side-shell')!
    if (change === 'reading') {
      panel.innerHTML = '<div data-hub-reading="switchable"><button>编辑规则</button></div>'
    } else if (change === 'hidden') panel.hidden = true
    else if (change === 'collapsed') useUIStore.getState().setAgentPanelMode('hidden')
    else if (change === 'different')
      panel.querySelector<HTMLElement>('[data-agent-landmark]')!.dataset.agentCommandConversation =
        reading
    else if (change === 'workspace')
      useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/other') })
    else if (change === 'tab') useTabStore.setState({ activeTabId: null })
    else if (change === 'selection') editor.getSelectionText = () => '其他选区'
    else if (change === 'snapshot') {
      const target = selectionContext(EMBEDDED_ID).target!
      if (target.kind !== 'markdown-selection') throw Error()
      editor.getSelectionTarget = () => ({
        ...target,
        kind: 'editor',
        editorKind: 'markdown',
        range: { ...target.range, sourceSnapshot: 'another row' },
      })
    } else if (change === 'conversation') {
      const next = state.createConversation({ runtime: state.conversations[id].runtime })
      panel.querySelector<HTMLElement>('[data-agent-landmark]')!.dataset.agentCommandConversation =
        next
    } else unregister()
    await expect(pending).rejects.toThrow(change === 'reading' ? '编辑规则' : undefined)
    for (const chat of Object.values(useAgentStore.getState().conversations))
      expect(chat.mountedResources).toHaveLength(0)
  })
})
