import type { MarkdownSelectionRange } from '../markdown/markdown-codec'
import type { MarkdownTableTarget } from '../markdown/markdown-table-ops'

export type ContextTarget =
  | { kind: 'voice-bar' }
  | {
      kind: 'desktop-entry'
      workspaceKey: string | null
      tabScope?: string
      hostKey?: string
      tabId?: string
      deviceId?: string
      connectionId?: string
      heading: string
      primary: string
      disconnect?: string
      elsewhere: boolean
    }
  | {
      kind: 'app-development'
      workspaceKey: string | null
      nodeKey: string
      nodeId: string | null
      featureId: string | null
      productId: string | null
      reference?: 'source' | 'broken'
      item?: import('@shared/app-development').ProductNodeRef['item']
      control?: string
      title?: string
    }
  | {
      kind: 'file'
      workspaceKey: string | null
      path: string
      name: string
      fileType: 'file' | 'directory'
      extension?: string
      expanded?: boolean
    }
  | {
      kind: 'tab'
      workspaceKey: string | null
      tabId: string
      tabType: string
      androidSerial?: string | null
    }
  | {
      /** ADR 0082: local path from a folder tab or a Finder shortcut. */
      kind: 'local-entry'
      finderOnly?: { label: string; disabledReason?: string; missingMessage?: string }
      linkTarget?: string
      unresolvedLink?: boolean
      inCurrentProject?: boolean
      workspaceKey: string | null
      tabId: string
      path: string
      name: string
      fileType: 'file' | 'directory'
    }
  | {
      kind: 'project'
      workspaceKey: string
      path: string
      /** Saved display name, when the surface already shows it. */
      name?: string
    }
  | {
      kind: 'remote-workspace'
      workspaceKey: string
      name?: string
    }
  | {
      kind: 'activity'
      activityId: string
      capability?: {
        pinned: boolean
        generation: number
        panel: boolean
        surface?: 'directory' | 'page' | 'home'
      }
    }
  | {
      kind: 'sidebar'
      workspaceKey: string | null
      panelId: string
    }
  | {
      kind: 'status-item'
      workspaceKey: string | null
      itemId: string
    }
  | {
      kind: 'layout'
      workspaceKey: string | null
      area: 'sidebar' | 'agent'
    }
  | {
      kind: 'thread'
      reference?: import('../agent-conversations/message-reference').MessageReference
      surface?: 'project-dock'
      workspaceKey: string | null
      conversationId: string
      activeRunId?: string | null
    }
  | {
      kind: 'remote-thread'
      surface?: 'project-dock'
      workspaceKey: string
      sessionId: string
      ref: import('@shared/workspace-ref').RemoteWorkspaceRef
    }
  | {
      kind: 'codexhost-thread'
      surface?: 'project-dock'
      turnId?: string
      epoch?: string
      workspaceKey: string
      sessionId: string
    }
  | {
      kind: 'message'
      resolveLinkUrl?: () => string | null
      workspaceKey: string | null
      conversationId: string
      messageId: string
      branchSurface?: 'side' | 'center'
      panelId?: string
      remoteCommandWorkspace?: import('@shared/workspace-ref').RemoteWorkspaceRef
      codeBlock?: Pick<
        import('@shared/terminal').TerminalCodeBlockSource,
        'contentIndex' | 'line' | 'inlineIndex'
      >
    }
  | {
      kind: 'editor'
      workspaceKey: string | null
      tabId: string
      filePath: string
      editorKind: 'markdown' | 'source'
      range: MarkdownSelectionRange | null
      dirty: boolean
      linkUrl?: string | null
      imageSrc?: string | null
      /** Set when the menu opened inside a Markdown table (cell, row/column grip or range). */
      table?: MarkdownTableTarget | null
    }
  | {
      kind: 'terminal'
      workspaceKey: string | null
      tabId: string
      sessionId: string
      selectionText: string
      status: string
    }
  | { kind: 'message-image'; workspaceKey: string | null; src: string; title: string }
  | { kind: 'rendered-image'; workspaceKey: string | null; tabId?: string; imageSrc: string }
  | {
      kind: 'image-preview'
      workspaceKey: string | null
      tabId: string
      filePath: string
    }
  | {
      /** A read-only Altium drawing; `component` is the PCB part under the pointer, if any. */
      kind: 'altium-drawing'
      imageSrc?: string
      workspaceKey: string | null
      tabId: string
      filePath: string
      fileName: string
      documentKind: 'schematic' | 'pcb'
      /** Layer shown when the menu opened; empty means all layers. */
      layer: string
      component?: {
        designator: string
        comment?: string
        footprint?: string
        side: 'top' | 'bottom' | 'unknown'
      }
    }
  | {
      kind: 'data-source'
      workspaceKey: string | null
      sourceId: string
      sourceName: string
    }
  | {
      kind: 'data-collection'
      workspaceKey: string | null
      sourceId: string
      collection: string
    }
  | {
      kind: 'saved-query'
      workspaceKey: string | null
      sourceId: string
      queryId: string
      queryName: string
      collection: string
    }
  | {
      kind: 'data-record'
      workspaceKey: string | null
      tabId: string
      sourceId: string
      collection: string
      recordId: string
    }
  | {
      kind: 'frontend-page'
      workspaceKey: string
      generation: number
      row: string
    }
  | {
      kind: 'production'
      workspaceKey: string
      workspacePath: string
    }
  | {
      kind: 'android'
      serial?: string | null
      workspaceKey: string | null
      tabId: string
      available: boolean
      connected: boolean
      unavailableReason?: string
    }
  | {
      kind: 'setting'
      settingKey: string
      label: string
      modified: boolean
    }
  | {
      kind: 'conversation-selection'
      resolveLinkUrl?: () => string | null
      text: string
      assistant?: boolean
      workspaceKey: string | null
    }
  | {
      kind: 'page-selection'
      text: string
      workspaceKey: string | null
      tabId: string
      title: string
    }
  | {
      kind: 'markdown-selection'
      workspaceKey: string | null
      tabId: string
      filePath: string
      range: MarkdownSelectionRange
      dirty: boolean
    }

export type ContextTargetKind = ContextTarget['kind']

export const CONTEXT_TARGET_KINDS = [
  'file',
  'tab',
  'local-entry',
  'project',
  'remote-workspace',
  'activity',
  'sidebar',
  'voice-bar',
  'desktop-entry',
  'status-item',
  'layout',
  'thread',
  'remote-thread',
  'codexhost-thread',
  'message',
  'editor',
  'terminal',
  'image-preview',
  'rendered-image',
  'message-image',
  'altium-drawing',
  'app-development',
  'data-source',
  'data-collection',
  'saved-query',
  'data-record',
  'frontend-page',
  'production',
  'android',
  'setting',
  'conversation-selection',
  'page-selection',
  'markdown-selection',
] as const satisfies readonly ContextTargetKind[]

type MissingContextTargetKind = Exclude<ContextTargetKind, (typeof CONTEXT_TARGET_KINDS)[number]>
const allContextTargetKindsAreInventoried: MissingContextTargetKind extends never ? true : never =
  true
void allContextTargetKindsAreInventoried

export class StaleContextTargetError extends Error {}

export type CommandSource = 'palette' | 'shortcut' | 'toolbar' | 'context-menu'

export interface CommandContext {
  workspaceTarget?: import('../../stores/workspace-store').WorkspaceTarget
  generation?: number
  source: CommandSource
  target?: ContextTarget
  inputValue?: string
}

export function targetMatchesWorkspace(
  target: ContextTarget,
  workspaceKey: string | null,
): boolean {
  if (target.kind === 'project' || target.kind === 'remote-workspace') return true
  if (!('workspaceKey' in target)) return true
  return target.workspaceKey === workspaceKey
}
