import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatRendererErrorReport } from '../../shared/renderer-errors'
import { RendererErrorStore } from './renderer-error-store'

describe('RendererErrorStore', () => {
  let dir: string
  const file = () => join(dir, 'renderer-errors.json')
  const open = (appVersion = '1.0.0') => new RendererErrorStore({ userDataPath: dir, appVersion })
  const crash = (message: string) => ({
    kind: 'render' as const,
    area: '整个窗口',
    message,
    stack: `Error: ${message}\n    at ProjectStrip`,
    componentStack: '\n    at ProjectStrip',
  })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'renderer-errors-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps a crash with its stacks across restarts and upgrades', () => {
    open().record(crash('boom'))
    const next = open('1.0.1')
    next.record(crash('boom'))
    expect(next.list().map((entry) => entry.appVersion)).toEqual(['1.0.0', '1.0.1'])
    const report = formatRendererErrorReport(open().list())
    expect(report).toContain('渲染出错 · 整个窗口')
    expect(report).toContain('- 错误：boom')
    expect(report).toContain('at ProjectStrip')
    expect(statSync(file()).mode & 0o777).toBe(0o600)
  })

  it('merges repeats so retries cannot evict another crash, and stays bounded', () => {
    const store = open()
    store.record(crash('first'))
    for (let i = 0; i < 50; i++) store.record(crash('loop'))
    expect(store.list().map(({ message, count }) => [message, count])).toEqual([
      ['first', 1],
      ['loop', 50],
    ])
    for (let i = 0; i < 30; i++) store.record(crash(`e${i}`))
    expect(store.list()).toHaveLength(20)
    expect(store.list().at(-1)?.message).toBe('e29')
  })

  it('redacts secrets before writing', () => {
    open().record(crash('token=abc123 /Users/alice/x https://a.test/p?key=private'))
    expect(readFileSync(file(), 'utf8')).not.toMatch(/abc123|alice|private/)
  })

  it('starts empty from a damaged file and can record again', () => {
    writeFileSync(file(), '{broken')
    const store = open()
    expect(store.list()).toEqual([])
    store.record(crash('after'))
    expect(open().list()).toHaveLength(1)
    writeFileSync(file(), JSON.stringify([{ kind: 'render' }, null, ...store.list()]))
    expect(open().list()).toHaveLength(1)
  })
})
