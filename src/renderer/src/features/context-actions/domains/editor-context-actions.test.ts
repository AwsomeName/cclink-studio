import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../../stores/agent-store'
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

function openHome(): void {
  useTabStore.getState().openTab({ type: 'workspace-home', title: '我的空间', icon: '⌂' })
}

let unregister: (() => void) | null = null

beforeEach(() => {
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
  vi.stubGlobal('requestAnimationFrame', () => 0)
})

afterEach(() => {
  unregister?.()
  unregister = null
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
      { embedded: true },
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
    unregister = registerEditorContextSurface(EMBEDDED_ID, embedded, { embedded: true })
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
    const dispose = registerEditorContextSurface(EMBEDDED_ID, surface(), { embedded: true })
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
    unregister = registerEditorContextSurface(EMBEDDED_ID, embedded, { embedded: true })

    await command('editor.copy').action(selectionContext(EMBEDDED_ID))
    expect(embedded.copy).toHaveBeenCalledTimes(1)
  })

  it('mounts the selection of an embedded editor on the active conversation', async () => {
    openHome()
    unregister = registerEditorContextSurface(EMBEDDED_ID, surface(), { embedded: true })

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
    useTabStore.getState().openTab({
      type: 'agent-role',
      title: '角色配置',
      icon: '◇',
      agentRole: { roleId: 'fact-checker', version: 1 },
    })
    unregister = registerEditorContextSurface(EMBEDDED_ID, surface(), { embedded: true })

    await expect(
      Promise.resolve().then(() => command('editor.copy').action(selectionContext(EMBEDDED_ID))),
    ).rejects.toThrow('编辑器 Tab 已切换')
  })

  it('still rejects a real editor tab that is not active', async () => {
    useTabStore.getState().openTab({
      type: 'editor',
      title: 'a.md',
      icon: '📝',
      filePath: '/a.md',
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
      { embedded: true },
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
    unregister = registerEditorContextSurface(EMBEDDED_ID, focusedSurface(SELECTED), {
      embedded: true,
    })
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    expect(mounted()).toHaveLength(1)
    expect(mounted()[0]).toMatchObject({ label: '1125_周三.md:L142-L142' })
  })

  it('does not add the same selection twice', async () => {
    openHome()
    unregister = registerEditorContextSurface(EMBEDDED_ID, focusedSurface(SELECTED), {
      embedded: true,
    })
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    await command(SEND_SELECTION_COMMAND_ID).action({ source: 'shortcut' })
    expect(mounted()).toHaveLength(1)
  })

  it('asks for a selection instead of sending anything when nothing is selected', async () => {
    openHome()
    unregister = registerEditorContextSurface(EMBEDDED_ID, focusedSurface(null), {
      embedded: true,
    })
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
      { embedded: true },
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
