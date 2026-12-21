import { afterEach, describe, expect, it } from 'vitest'
import { useBoardActivity, type BoardNotice } from './board-activity'

const ready: BoardNotice = {
  workspaceKey: '/workspace',
  path: '/workspace/ring.kicad_pcb',
  conversationId: 'chat',
  board: { runId: 'run', revision: 3, phase: 'ready', label: '已读取电路板' },
}

describe('live PCB card', () => {
  afterEach(() => useBoardActivity.setState({ entries: [] }))

  it.each(['applied', 'waiting'] as const)('keeps the %s step across repeat reads', (phase) => {
    const { receive } = useBoardActivity.getState()
    receive(ready)
    const step = { ...ready, board: { ...ready.board, phase, ticket: 'one-use' } }
    receive(step)
    receive(ready)
    expect(useBoardActivity.getState().entries).toEqual([step])
    const next = { ...ready, board: { ...ready.board, runId: 'next' } }
    receive(next)
    expect(useBoardActivity.getState().entries).toEqual([next])
  })

  it('keeps the paint receipt active when the card is dismissed mid-step', () => {
    const { receive, dismiss } = useBoardActivity.getState()
    const board = { ...ready.board, phase: 'applied' as const, ticket: 'paint' }
    receive({ ...ready, board })
    dismiss(useBoardActivity.getState().entries[0])
    expect(useBoardActivity.getState().entries[0]).toMatchObject({ dismissed: true, board })
    receive({ ...ready, board: { ...board, revision: 4, ticket: 'next' } })
    expect(useBoardActivity.getState().entries[0].dismissed).toBeUndefined()
  })

  it('keeps cards for different conversations and boards separate', () => {
    const { receive, dismiss } = useBoardActivity.getState()
    receive(ready)
    const second = { ...ready, conversationId: 'second' }
    receive(second)
    const other = { ...ready, path: '/workspace/other.kicad_pcb' }
    receive(other)
    dismiss(useBoardActivity.getState().entries[1])
    expect(useBoardActivity.getState().entries).toEqual([other, ready])
  })
})
