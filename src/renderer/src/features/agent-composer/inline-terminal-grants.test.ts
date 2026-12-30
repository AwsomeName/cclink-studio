import { it, expect, vi } from 'vitest'
import { insertReferenceAt, parseMessageParts } from '@shared/message-parts'
import { inlineTerminalGrants, rememberTerminalChoice } from './inline-terminal-grants'
import { useTabStore } from '../../stores/tab-store'
import {
  candidatePickerFromInput,
  pickInlineCandidate,
} from '../agent-conversations/candidate-picker'
import type { ComposerEditorHandle } from './composer-handle'
import type { AgentResourceCandidate } from '../agent-conversations/view-model'

it('rejects unchosen, altered or stale terminals and releases only temporary grants', async () => {
  const access = vi.fn().mockResolvedValue('temp')
  vi.stubGlobal('window', { cclinkStudio: { terminal: { access } } })
  const original = useTabStore.getState()
  try {
    useTabStore.setState({
      tabs: [
        {
          id: 't',
          type: 'terminal',
          terminal: { sessionId: 'term', runtime: { workspaceRef: { kind: 'local', path: '/p' } } },
        },
      ] as never,
    })
    const value = insertReferenceAt(
      '',
      {
        kind: 'terminal',
        label: 'shell',
        ref: { type: 'terminal', workspaceKey: '/p', tabId: 't' },
      },
      { start: 0, end: 0 },
    ).value
    const item = parseMessageParts(value).refs[0]
    const send = () => inlineTerminalGrants(value, 'c', 'c', [], () => true)
    await expect(send()).rejects.toThrow('需重新选择')
    rememberTerminalChoice(item, 'c')
    await expect(inlineTerminalGrants(value, 'other', 'other', [], () => true)).rejects.toThrow()
    await expect(
      inlineTerminalGrants(value.replaceAll('shell', 'rogue'), 'c', 'c', [], () => true),
    ).rejects.toThrow()
    const reused = await inlineTerminalGrants(
      value,
      'c',
      'c',
      [{ ...item, ref: { ...item.ref, terminalMount: 'existing' } }],
      () => true,
    )
    expect(reused.grants.get(item.id)).toBe('existing')
    await reused.release()
    expect(access).not.toHaveBeenCalled()
    const temporary = await send()
    expect(temporary.grants.get(item.id)).toBe('temp')
    let live = true
    let end = () => {}
    const unwatch = vi.fn()
    temporary.watch(
      (check) => {
        end = check
        return unwatch
      },
      () => live,
    )
    expect(access).toHaveBeenCalledTimes(1)
    live = false
    end()
    expect(unwatch).toHaveBeenCalledOnce()
    await temporary.release()
    expect(access).toHaveBeenCalledTimes(2)
    expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'temp' })
    useTabStore.setState({ tabs: [] })
    await expect(send()).rejects.toThrow('关闭')
  } finally {
    useTabStore.setState(original, true)
    vi.unstubAllGlobals()
  }
})
it('matches mentions at the caret and replaces exactly the unchanged query', () => {
  for (const prefix of ['a', '9', '.', '_', '-'])
    expect(candidatePickerFromInput(prefix + '@b')).toBeNull()
  for (const prefix of ['', '请看', '，', '[引用1: a]']) {
    const end = prefix.length + 2
    const value = prefix + '@a后文'
    const picker = candidatePickerFromInput(value, end)
    const editor = {
      selectionEnd: end,
      value,
      insertReference: vi.fn(() => ({ status: 'inserted' })),
    } as unknown as ComposerEditorHandle
    const item = { kind: 'file', ref: { type: 'file' } } as AgentResourceCandidate
    expect(pickInlineCandidate(editor, picker, item, 's', 'w')).toBe(true)
    expect(editor.insertReference).toHaveBeenCalledWith(expect.anything(), { start: end - 2, end })
    pickInlineCandidate({ ...editor, value: 'changed' }, picker, item, 's', 'w')
    expect(editor.insertReference).toHaveBeenCalledTimes(1)
  }
})
