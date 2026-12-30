import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8')
}

describe('unified Agent Panel production boundary', () => {
  it('reserves the low-level pasted text codec for the shared message protocol', () => {
    const root = new URL('../../../../', import.meta.url)
    const callers: string[] = []
    for (const entry of readdirSync(root, { recursive: true })) {
      const path = entry.toString().replaceAll('\\', '/')
      if (
        !/\.[cm]?[jt]sx?$/.test(path) ||
        path === 'shared/pasted-text.ts' ||
        path === 'renderer/src/components/agent-panel/unified-agent-panel-architecture.test.ts'
      )
        continue
      const source = readFileSync(new URL(path, root), 'utf8')
      if (
        /\b(?:pastedTextCodec|parsePastedText|withPastedText|editPastedTextBody)\b|['"][^'"\n]*\/pasted-text(?:\.ts)?['"]/.test(
          source,
        )
      )
        callers.push(path)
      if (
        /^(?:renderer\/src\/(?:components\/agent-panel|features\/(?:agent-composer|agent-conversations|codexhost-workspace|cclink-remote)))\//.test(
          path,
        ) &&
        !path.includes('.test.')
      ) {
        expect(source, path).not.toMatch(/@tiptap\/pm\/history|prosemirror-history/)
        if (!path.endsWith('/agent-panel/agent-panel-view.tsx'))
          expect(source, path).not.toMatch(/<ComposerEditor\b/u)
        if (
          !path.endsWith('/agent-composer/composer-editor.tsx') &&
          !path.endsWith('/agent-composer/use-composer-undo.ts')
        )
          expect(source, path).not.toMatch(/\buseComposerUndo\(/u)
        if (path.endsWith('/agent-composer/composer-editor.tsx'))
          expect(source.match(/new EditorView\b/g)).toHaveLength(1)
        else expect(source, path).not.toMatch(/new EditorView\b/)
      }
    }
    expect(callers).toEqual(['shared/message-parts.ts'])
  })

  it('keeps one production call site for each layer, including future hosts', () => {
    const root = new URL('../../', import.meta.url)
    const owners = new Map<string, string[]>()
    for (const entry of readdirSync(root, { recursive: true })) {
      const path = entry.toString().replaceAll('\\', '/')
      if (!path.endsWith('.tsx') || /\.(test|spec)\.tsx$/.test(path)) continue
      const source = readFileSync(new URL(path, root), 'utf8')
      for (const [, name] of source.matchAll(
        /<(ProjectConversation|AgentPanelView|PanelHeader|MountedResourceBar|ComposerAttachments|AgentContextUsageControl|ComposerFrame|AgentComposerToolbarView|QueuedMessageList|MessageTimeline|QuestionCard|PermissionCard)\b/g,
      )) {
        owners.set(name, [...(owners.get(name) ?? []), path])
      }
    }
    const view = 'components/agent-panel/agent-panel-view.tsx'
    expect(owners.get('ProjectConversation')?.sort()).toEqual([
      'components/agent-panel/AgentPanel.tsx',
      'features/cclink-remote/remote-agent-controller.tsx',
      'features/codexhost-workspace/CodexHostAgentPanel.tsx',
    ])
    owners.delete('ProjectConversation')
    expect(Object.fromEntries(owners)).toEqual({
      AgentPanelView: ['components/agent-panel/project-conversation.tsx'],
      PanelHeader: [view],
      MountedResourceBar: [view],
      ComposerAttachments: [view],
      AgentContextUsageControl: [view],
      ComposerFrame: [view],
      AgentComposerToolbarView: [view],
      QueuedMessageList: [view],
      MessageTimeline: [view],
      QuestionCard: [view],
      PermissionCard: [view],
    })
  })

  it('limits the CodexHost wrapper to panel layout and its separate consent dialog', () => {
    const styles = read('../../assets/main.css')
    const selectors = [...styles.matchAll(/\.chs-panel\b[^{]*\{/g)].map(([rule]) =>
      rule.slice(0, -1).trim(),
    )
    for (const selector of selectors) {
      expect(['.chs-panel', '.chs-panel > .agent-panel']).toContain(selector)
    }
  })

  it('does not fight the workspace fallback while a Browser Tab binding is loading', () => {
    const source = read('./AgentPanel.tsx')
    const missingBinding = source.slice(
      source.indexOf('if (!conversationId) {'),
      source.indexOf('const bindingKey = activeTabConversationTask'),
    )
    // agent-default has no local workspace and is excluded by buildQuickThreadList. Selecting it
    // here makes the workspace effect select the article again, repeating until React aborts.
    expect(missingBinding).toContain('focusedTabConversationRef.current = null')
    expect(missingBinding).not.toContain('switchConversation(')
    expect(missingBinding).not.toContain('createConversation(')
  })

  it('routes both layout positions through the single AgentPanel entry', () => {
    const appSource = read('../../App.tsx')
    const workspaceSource = read('./agent-workspace.tsx')

    expect(appSource).not.toContain('RemoteAgentPanel')
    // Both positions go through AgentWorkspace, which shows the chat or, in the same place, the
    // conversation list (ADR 0042); it renders the single AgentPanel entry.
    expect(appSource.match(/<AgentPanel\b/gu)).toBeNull()
    expect(appSource).toContain('<AgentWorkspace variant="center"')
    expect(appSource.match(/<AgentWorkspace\b/gu)).toHaveLength(2)
    expect(workspaceSource.match(/<AgentPanel\b/gu)).toHaveLength(1)
    expect(workspaceSource).toContain('<AgentPanel variant={variant}')
    expect(workspaceSource).not.toContain('RemoteAgentPanel')
    expect(workspaceSource).not.toContain('<textarea')
    expect(workspaceSource).not.toMatch(
      /agent\.(abort|resetSession|closeConversation|onStreamEvent)/u,
    )
  })

  it('keeps all production layout and the editor inside the fixed AgentPanelView', () => {
    const viewSource = read('./agent-panel-view.tsx')
    const localControllerSource = read('./AgentPanel.tsx')
    const remoteControllerSource = read('../../features/cclink-remote/remote-agent-controller.tsx')

    expect(viewSource).not.toContain('<textarea')
    expect(viewSource.match(/<ComposerEditor\b/gu)).toHaveLength(1)
    expect(viewSource).toContain('nativeEvent.isComposing')
    expect(viewSource).toContain('nativeEvent.keyCode === 229')
    expect(viewSource).toContain('onPointerDown={focusRenderer}')
    expect(viewSource).toContain('onFocus={focusRenderer}')
    expect(viewSource).toContain('export function PanelHeader')
    expect(viewSource.match(/<ConversationTitleEditor\b/g)).toHaveLength(1)
    expect(viewSource + read('../../features/agent-composer/AgentComposerToolbar.tsx')).not.toMatch(
      /\bvariant\s*[!=]=|\bcompact\s*[?:=]/u,
    )
    expect(viewSource).toContain('export function MessageTimeline')
    expect(viewSource).not.toContain('onSubmitChoices')
    // Question drafts must live in the external store so side and center share state.
    expect(viewSource).toContain('useQuestionDrafts')
    expect(viewSource).not.toMatch(/useState.*QuestionDraft|QuestionDraft.*useState/u)
    expect(viewSource).toContain('export function NoticePermissionArea')
    expect(viewSource).not.toMatch(/<ContextBar|<EmptyState/u)
    expect(viewSource).toContain('export function ComposerFrame')
    expect(viewSource).toContain('export function ActionBar')
    expect(localControllerSource).not.toContain('<textarea')
    expect(remoteControllerSource).not.toContain('<textarea')
    expect(localControllerSource).not.toContain('AgentPanelSurface')
    expect(remoteControllerSource).not.toContain('AgentPanelSurface')
    expect(remoteControllerSource).not.toContain('remote-agent-panel-toolbar')
    expect(remoteControllerSource).not.toContain('RemoteAgentMessage')
    expect(remoteControllerSource).not.toContain('agent.sendMessage')
  })

  it('does not expose class or arbitrary layout slots to either controller', () => {
    const viewSource = read('./agent-panel-view.tsx')
    expect(viewSource).not.toContain('containerClassName')
    expect(viewSource).not.toContain('textareaClassName')
    expect(viewSource).not.toContain('inputContainerClassName')
    expect(viewSource).not.toMatch(/children\??:/u)
  })

  it('uses one clipboard and diagnostic flow for every project provider', () => {
    const shared = read('./use-conversation-diagnostics.ts')
    expect(shared).toContain('await collectUnifiedDiagnosticReport(facts)')
    expect(shared).toContain('await copyTextToClipboard(report)')
    for (const path of [
      './AgentPanel.tsx',
      '../../features/cclink-remote/remote-agent-controller.tsx',
      '../../features/codexhost-workspace/CodexHostAgentPanel.tsx',
    ]) {
      const source = read(path)
      expect(source, path).toContain('useConversationDiagnostics(')
      expect(source, path).not.toMatch(
        /collectUnifiedDiagnosticReport|copyTextToClipboard|navigator\.clipboard|完整诊断日志已复制/,
      )
    }
  })

  it('keeps provider-specific input and toolbar decisions out of all project hosts', () => {
    const shared = read('./project-conversation.tsx')
    const view = read('./agent-panel-view.tsx')
    const toolbar = read('../../features/agent-composer/AgentComposerToolbar.tsx')
    const tab = read('../workbench/WorkbenchAgentConversation.tsx')
    expect(shared.match(/\buseImageImport\(/g)).toHaveLength(1)
    expect(shared.match(/\busePreparedImageSend\(/g)).toHaveLength(1)
    for (const path of [
      './AgentPanel.tsx',
      '../../features/cclink-remote/remote-agent-controller.tsx',
      '../../features/codexhost-workspace/CodexHostAgentPanel.tsx',
    ]) {
      const source = read(path)
      expect(source, path).toContain('<ProjectConversation')
      expect(source, path).not.toMatch(
        /\b(?:useImageImport|usePreparedImageSend|startImageImport|importAgentImageFiles)\b|onAddImages:|imageDisabledReason:/,
      )
      expect(source, path).not.toMatch(
        /contextChips:|inputLabel:|buildActiveContextChips|canEdit:|changeWaiting|takeForEditing|removeWaiting|EDIT_PAUSE|已手动暂停队列|已暂停自动发送/,
      )
      expect(source, path).not.toMatch(
        /<ComposerEditor|EditorView|contentEditable|<AgentPanelView|<textarea|onKeyDownBeforeSubmit|onPaste:|onDrop:|submitLabel:|actionBar:|useComposerHistory|Enter 加入队列/,
      )
    }
    expect(tab).toContain('pinnedId={conversationId}')
    expect(tab).not.toMatch(
      /<textarea|ComposerToolbar|onKeyDown|switchConversation|createConversationRunController/,
    )
    expect(shared.match(/<AgentPanelView\b/g)).toHaveLength(1)
    expect(view.match(/<AgentComposerToolbarView\b/g)).toHaveLength(1)
    const scroll = read('../../features/agent-conversations/use-conversation-scroll.ts')
    expect(view + shared + toolbar + scroll).not.toMatch(
      /(?:model|session)\.runtime\s*[!=]=|SimpleRuntimeMenu|allowQueueWhileRunning|actionBar\.kind/,
    )
    expect(toolbar).not.toMatch(/useAgentStore|window\.cclinkStudio|useRuntimeQuotaStore/)
  })
})
