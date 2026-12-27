import { describe, expect, it } from 'vitest'
import {
  decideCodexHostStreamEvent as decide,
  readCodexHostEventLine,
} from './codexhost-stream-events'

const cursor = Object.freeze({ epoch: 'e1', sequence: 5 })
const online = Object.freeze({ state: 'online', retries: 0, cursor } as const)
const replay = Object.freeze({ ...online, replayThrough: cursor })
const hello = (sequence: number, reset = false, epoch = 'e1') =>
  JSON.stringify({ type: 'hello', reset, cursor: { epoch, sequence } })
const changed = (sequence: number, epoch = 'e1') =>
  JSON.stringify({ type: 'changed', cursor: { epoch, sequence } })

describe('CodexHost NDJSON', () => {
  it('trims complete lines and keeps an unterminated tail across chunks', () => {
    const tail = '{"type":"hel'
    const frame = readCodexHostEventLine('  {} \r\n\n' + tail)
    expect(frame).toEqual({ line: '{}', rest: '\n' + tail })
    expect(readCodexHostEventLine(frame!.rest)).toEqual({ line: '', rest: tail })
    expect(readCodexHostEventLine(tail)).toBeUndefined()
    expect(readCodexHostEventLine(tail + 'lo"}\n')).toEqual({ line: '{"type":"hello"}', rest: '' })
  })

  it('checks the entire buffer limit before splitting any lines', () => {
    const buffer = '{}\n' + 'x'.repeat(8 * 1024 * 1024 - 3)
    expect(readCodexHostEventLine(buffer)?.line).toBe('{}')
    expect(() => readCodexHostEventLine(buffer + 'x')).toThrow('event line too long')
  })

  it.each(['{', 'null', '[]', '42', '{}', '{"type":"ping"}'])('ignores %s', (line) => {
    expect(decide(line, replay)).toEqual({ kind: 'ignore' })
  })
})

describe('hello and reset', () => {
  it('initializes a new stream at sequence zero without refreshing files', () => {
    expect(decide(hello(0, false, ' e1 '), { state: 'connecting', retries: 0 })).toEqual({
      kind: 'hello',
      epoch: 'e1',
      cursorToSet: { epoch: 'e1', sequence: 0 },
      refreshSessions: true,
      refreshFiles: false,
    })
  })

  it('refreshes on reconnect without jumping to the announced replay end', () => {
    expect(decide(hello(20), { ...replay, state: 'reconnecting', retries: 1 })).toEqual({
      kind: 'hello',
      epoch: 'e1',
      cursorToSet: undefined,
      refreshSessions: true,
      refreshFiles: true,
    })
    expect(decide(changed(6), replay)).toMatchObject({
      kind: 'changed',
      cursorToSet: { epoch: 'e1', sequence: 6 },
      clearReplayThrough: true,
    })
  })

  it('leaves an open stream alone on a repeated hello even after retries', () => {
    expect(decide(hello(9), { ...online, retries: 1 })).toEqual({
      kind: 'hello',
      epoch: 'e1',
      cursorToSet: undefined,
      refreshSessions: false,
      refreshFiles: false,
    })
  })

  it.each(['online', 'checking'] as const)(
    'recognizes an advancing in-band lag reset while %s',
    (state) => {
      expect(decide(hello(6, true), { ...replay, state, deferBackground: true })).toEqual({
        kind: 'lag-reset',
        cursor: { epoch: 'e1', sequence: 6 },
      })
    },
  )

  it.each([
    ['new epoch without reset flag', hello(1, false, 'e2'), online, 'e2', 1],
    ['new epoch with a higher sequence', hello(9, true, 'e2'), online, 'e2', 9],
    ['equal sequence', hello(5, true), online, 'e1', 5],
    ['stale sequence', hello(2, true), online, 'e1', 2],
    ['reconnecting', hello(9, true), { ...online, state: 'reconnecting' }, 'e1', 9],
    ['no prior cursor', hello(9, true), { ...online, cursor: undefined }, 'e1', 9],
  ] as const)('performs a full reset for %s', (_, line, snapshot, epoch, sequence) => {
    expect(decide(line, snapshot)).toEqual({
      kind: 'reset',
      epoch,
      cursorToSet: { epoch, sequence },
      refreshSessions: true,
      refreshFiles: true,
    })
  })

  it('keeps the old cursor on an incomplete reset but still reports the epoch for the cache', () => {
    expect(decide('{"type":"hello","cursor":{"epoch":"e2","sequence":"7"}}', online)).toEqual({
      kind: 'reset',
      epoch: 'e2',
      cursorToSet: undefined,
      refreshSessions: true,
      refreshFiles: true,
    })
    expect(decide('{"type":"hello"}', online)).toMatchObject({
      kind: 'reset',
      epoch: undefined,
      cursorToSet: undefined,
    })
  })
})

describe('changed', () => {
  it('ignores duplicate and out-of-order overlap until the replay boundary is crossed', () => {
    for (const sequence of [5, 3, 5, 4])
      expect(decide(changed(sequence), replay)).toEqual({ kind: 'ignore' })
    expect(decide(changed(6), replay)).toMatchObject({ kind: 'changed', clearReplayThrough: true })
  })

  it('accepts a lower sequence from a different epoch and ends overlap filtering', () => {
    expect(decide(changed(1, 'e2'), replay)).toMatchObject({
      kind: 'changed',
      cursorToSet: { epoch: 'e2', sequence: 1 },
      clearReplayThrough: true,
    })
  })

  it('does not impose a sequence floor outside route replay', () => {
    expect(decide(changed(3), online)).toMatchObject({
      kind: 'changed',
      cursorToSet: { epoch: 'e1', sequence: 3 },
      clearReplayThrough: false,
    })
  })

  it.each([null, { epoch: ' ', sequence: 9 }, { epoch: 'e1', sequence: '9' }])(
    'still delivers changed with incomplete cursor %j without consuming the replay boundary',
    (invalid) => {
      expect(decide(JSON.stringify({ type: 'changed', cursor: invalid }), replay)).toMatchObject({
        kind: 'changed',
        cursorToSet: undefined,
        clearReplayThrough: false,
      })
    },
  )

  it.each([
    ['turn/started', false, true, true],
    ['turn/start', false, false, true],
    ['turn/canceled', false, false, true],
    ['turn/error', false, false, true],
    ['error', false, false, true],
    ['thread/error', false, false, true],
    ['thread/title/updated', false, false, true],
    ['thread/closed', false, false, true],
    ['serverRequest/resolved', true, true, true],
    ['item/tool/requestUserInput', true, true, true],
    ['item/permissions/requestApproval', true, true, true],
    ['item/request/outputDelta', false, false, false],
    ['interaction/progress', false, false, false],
    ['request/tokenUsage/updated', false, false, false],
    ['turn/completed', false, true, true],
    ['turn/interrupted', false, false, true],
    ['turn/failed', false, false, true],
    ['item/requestApproval', true, true, true],
    ['interaction/updated', true, true, true],
    ['askQuestion', true, true, true],
    ['thread/name/set', false, false, true],
    ['thread/name/updated', false, false, true],
    ['thread/status/changed', false, false, true],
    ['turn/updated', false, false, false],
    ['turn/diff/updated', false, false, false],
    ['turn/plan/updated', false, false, false],
    ['thread/tokenUsage/updated', false, false, false],
    ['item/agentMessage/delta', false, false, false],
  ] as const)(
    'classifies %s for follow-up and content notification',
    (method, isApprovalEvent, isFollowUpEvent, immediate) => {
      const line = JSON.stringify({
        type: 'changed',
        threadId: ' th1 ',
        method: ' ' + method + ' ',
      })
      expect(decide(line, online)).toEqual({
        kind: 'changed',
        threadId: 'th1',
        method,
        isApprovalEvent,
        isFollowUpEvent,
        immediate,
        noteDirectory: true,
        cursorToSet: undefined,
        clearReplayThrough: false,
      })
    },
  )

  it('defers only directory work, preserving cursor and urgent follow-up decisions', () => {
    const line = JSON.stringify({
      type: 'changed',
      cursor,
      threadId: 't',
      method: 'turn/completed',
    })
    const normal = decide(line, online)
    expect(normal).toMatchObject({ kind: 'changed', immediate: true, cursorToSet: cursor })
    expect(decide(line, { ...online, deferBackground: true })).toEqual({
      ...normal,
      noteDirectory: false,
    })
  })
})
