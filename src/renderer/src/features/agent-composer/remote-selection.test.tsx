// @vitest-environment jsdom
import React, { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { createEditorContextCommands } from '../context-actions/domains/editor-context-actions'
import { SEND_SELECTION_COMMAND_ID } from '../context-actions/editor-context-surface'
import { ComposerEditor } from './composer-editor'
import type { ComposerEditorHandle } from './composer-handle'
import { remoteSelectionTarget } from './remote-selection'

afterEach(() => {
  useTabStore.setState(useTabStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  vi.unstubAllGlobals()
})
it.each(['codexhost', 'cclink'] as const)(
  'uses the visible %s project composer caret and rejects a mismatched key',
  async (transport) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    const ref = {
      ...remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'p', path: '/p' }),
      transport,
    }
    const workspaceKey = workspaceRefKey(ref)!
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    useCodexHostSessionStore.setState({
      workspaces: { [workspaceKey]: { selectedSessionId: null } },
    })
    const { key, write } = remoteSelectionTarget(ref)
    const command = createEditorContextCommands().find((c) => c.id === SEND_SELECTION_COMMAND_ID)!
    const send = async () => {
      await command.action({
        source: 'shortcut',
        target: { kind: 'conversation-selection', text: '原文', assistant: true, workspaceKey },
      })
    }
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    const editor = createRef<ComposerEditorHandle>()
    try {
      for (const variant of ['side', 'center']) {
        write('前后')
        await act(async () =>
          root.render(
            <div key={variant} className={'agent-panel agent-panel-' + variant}>
              <ComposerEditor
                session={key}
                ref={editor}
                draft="前后"
                placeholder="消息"
                data-draft-key={key}
                onChange={write}
              />
            </div>,
          ),
        )
        await act(async () => editor.current!.setSelectionRange(1, 1))
        expect(editor.current!.selectionStart).toBe(1)
        await act(send)
        expect(remoteSelectionTarget(ref).value.startsWith('前[引用1: 助手回复选区]后')).toBe(true)
        expect(editor.current!.value).toBe('前[引用1: 助手回复选区]后')
      }
      editor.current!.element.dataset.draftKey = 'other'
      write('保留')
      await expect(send()).rejects.toThrow(/会话|草稿/)
      expect(remoteSelectionTarget(ref).value).toBe('保留')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  },
)
