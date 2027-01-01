import { expect, it } from 'vitest'
import { parseTerminalExecutionEvent } from '../../shared/ipc/terminal'
import { terminalExecutionLine, terminalExecutionPatch } from '../../shared/terminal'
import { ShellIntegrationParser } from './terminal-shell-integration-parser'

const frame = (payload: string, nonce = 'abc') => '\x1b]6973;' + nonce + ';' + payload + '\x07'

it('recognizes every split, decodes escapes once, and preserves other terminal sequences', () => {
  const title = 'text\x1b]0;标题\x07\x1b[31m\x1b]69730;other\x07'
  const link = '\x1b]8;;https://example.org\x1b\\label\x1b]8;;\x1b\\\x1b]10;?\x07'
  const text =
    title + frame('P;/a ;中文🧭') + link + frame(String.raw`E;\\x1b\x1b\x07\x0a\x0d\x09\\`)
  const events = [{ cwd: '/a ;中文🧭' }, { command: '\\x1b\x1b\x07\n\r\t\\' }]
  const check = (chunks: string[]) => {
    const parser = new ShellIntegrationParser('abc')
    const parsed = chunks.map((chunk) => parser.push(chunk))
    expect(parsed.map((item) => item.output).join('') + parser.flush()).toBe(title + link)
    expect(parsed.flatMap((item) => item.events)).toEqual(events)
  }
  for (let i = 0; i <= text.length; i++) check([text.slice(0, i), text.slice(i)])
  check(text.split(''))
})

it('rejects forged frames, missing and invalid event types and oversized byte payloads', () => {
  const parser = new ShellIntegrationParser('abc')
  expect(
    parser.push(
      frame('P;/forged', 'abcd') + frame('E;echo fake', 'ab') + frame('P') + frame('X;unknown'),
    ),
  ).toEqual({ output: '', events: [] })
  expect(parser.push('\x1b]6973;abc;E;' + '中'.repeat(22000))).toEqual({ output: '', events: [] })
  expect(parser.push('x'.repeat(1000000) + '\x07good' + frame('P;/ok'))).toEqual({
    output: 'good',
    events: [{ cwd: '/ok' }],
  })
  expect(parser.flush()).toBe('')
})

it('releases incomplete ordinary prefixes exactly once and recovers at another ESC', () => {
  const parser = new ShellIntegrationParser('abc')
  expect(parser.push('before\x1b]697').output).toBe('before')
  expect(parser.flush()).toBe('\x1b]697')
  expect(parser.flush()).toBe('')
  expect(parser.push('\x1b\x1b]6973;bad\x1b[0m' + frame('E;pwd'))).toEqual({
    output: '\x1b\x1b[0m',
    events: [{ command: 'pwd' }],
  })
})

it('does not flush a private frame into the display, even on exit', () => {
  const parser = new ShellIntegrationParser('abc')
  expect(parser.push('ok\x1b]6973;abc;E;secret').output).toBe('ok')
  expect(parser.needsTimeout).toBe(false)
  expect(parser.flush()).toBe('')
})

it('validates bounded shell IPC events without projecting a lifecycle or output line', () => {
  const base = { kind: 'shell' as const, sessionId: 'test', timestamp: 1 }
  for (const patch of [{ cwd: '/here' }, { command: 'ls' }]) {
    const event = { ...base, ...patch }
    expect(parseTerminalExecutionEvent(event)).toEqual(event)
    expect(terminalExecutionLine(event)).toBeUndefined()
    expect(terminalExecutionPatch(event)).toBeUndefined()
  }
  for (const patch of [{}, { cwd: 1 }, { command: 'x'.repeat(4001) }, { cwd: 'x'.repeat(65537) }])
    expect(parseTerminalExecutionEvent({ ...base, ...patch })).toBeNull()
})

it('does not expose a partial nonce or resume emitting oversized payloads on idle', () => {
  const parser = new ShellIntegrationParser('nonce')
  for (const part of ['\x1b]6973;', 'non', 'ce;E;', 'x'.repeat(65536)]) {
    expect(parser.push(part).output).toBe('')
    expect(parser.needsTimeout).toBe(false)
  }
  expect(parser.push('private\x07ok')).toEqual({ output: 'ok', events: [] })
  parser.push('\x1b]6973;non')
  expect(parser.flush()).toBe('')
})
