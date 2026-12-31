import { useWorkspaceStore } from '../../../stores/workspace-store'
import { createConversationRuntimeForWorkspace } from '../../agent-conversations/view-model'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../stores/agent-store'
import type { CommandContext } from '../context-target'
import { parseMessageParts, withMessageParts } from '@shared/message-parts'
import {
  altiumMenuContributions,
  createAltiumContextCommands,
  describeAltiumComponent,
} from './altium-context-actions'

vi.stubGlobal('requestAnimationFrame', () => 0)

const commands = createAltiumContextCommands()
const command = (id: string) => commands.find((item) => item.id === id)!

const drawing = {
  kind: 'altium-drawing' as const,
  workspaceKey: '/air-app',
  tabId: 'pcb-tab',
  filePath: '/air-app/生产/LCD.PcbDoc',
  fileName: 'LCD.PcbDoc',
  documentKind: 'pcb' as const,
  layer: '',
}
const withPart: CommandContext = {
  source: 'context-menu',
  target: {
    ...drawing,
    component: { designator: 'U3', comment: 'LT8918', footprint: 'QFN32', side: 'top' },
  },
}
const blank: CommandContext = { source: 'context-menu', target: drawing }

beforeEach(() => {
  const workspace = { kind: 'local' as const, path: drawing.workspaceKey }
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
  useAgentStore
    .getState()
    .createConversation({ runtime: createConversationRuntimeForWorkspace(workspace) })
})
afterEach(() => vi.restoreAllMocks())

describe('altium context actions', () => {
  it('describes a picked part in one line', () => {
    const target = withPart.target as Extract<
      NonNullable<CommandContext['target']>,
      { kind: 'altium-drawing' }
    >
    expect(describeAltiumComponent(target, target.component!)).toBe(
      'LCD.PcbDoc 里的 U3（LT8918 · QFN32 · 顶层）：',
    )
  })

  it('shows part actions only when a part was right-clicked', () => {
    const send = command('altium.sendComponentToConversation')
    expect(send.visible?.(withPart)).toBe(true)
    expect(send.visible?.(blank)).toBe(false)
    expect(send.contextLabel?.(withPart)).toBe('发送 U3 到会话')
    expect(command('altium.sendDrawingToConversation').visible?.(blank)).toBe(true)
    expect(altiumMenuContributions.every((item) => item.targetKinds[0] === 'altium-drawing')).toBe(
      true,
    )
  })

  it('sends the drawing once while keeping the pinned copy', async () => {
    const id = useAgentStore.getState().activeConversationId
    await command('altium.sendDrawingToConversation').action(blank)
    await command('altium.mountToConversation').action(blank)
    const chat = useAgentStore.getState().conversations[id]
    expect(chat.mountedResources[0].ref.path).toBe(drawing.filePath)
    expect(parseMessageParts(chat.input).refs[0].ref.path).toBe(drawing.filePath)
  })

  it('adds the part to the question and keeps pasted attachments intact', () => {
    const store = useAgentStore.getState()
    const id = store.activeConversationId
    const previous = store.conversations[id].input
    const files = [{ id: 1, text: '日志\r\n'.repeat(40) + '末行  ' }]
    vi.spyOn(store, 'addMountedResource').mockImplementation(() => {})
    try {
      store.setInput(withMessageParts({ body: '检查', refs: [], files }), id)
      command('altium.sendComponentToConversation').action(withPart)
      const draft = parseMessageParts(useAgentStore.getState().conversations[id].input)
      expect(draft.files).toEqual(files)
      expect(draft.body).toMatch(/^\[引用1: LCD\.PcbDoc\]检查\nLCD\.PcbDoc 里的 U3/)
    } finally {
      store.setInput(previous, id)
    }
  })
})
