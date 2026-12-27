import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as ledgerFile from '../../shared/bot-supervisor/bot-supervision-file'
import { BotProjectStateStore } from './bot-project-store'

const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const ledger = `---
cclink: bot-supervision/1
id: project-task
scope: project
status: running
verify_commands:
  - pnpm test
updated: 2026-12-27T11:30:00+08:00
---
## 目标与约束
<!-- bot:steps -->
- [ ] S1 | kind=session | mode=inplace-locked | target= | attempts=0 | 检查
<!-- /bot:steps -->
<!-- bot:log -->
<!-- /bot:log -->`
const file = '项目.bot.md'
let dir: string, root: string, home: string, data: string, task: string, store: BotProjectStateStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'studio-bot-test-'))
  root = join(dir, 'project')
  mkdirSync(root)
  home = join(dir, 'data')
  data = join(home, 'bot', 'projects', hash('project-1'))
  task = join(root, 'Bot', '督导事务', file)
  store = new BotProjectStateStore(home, 'project-1', root)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
describe('project Bot state', () => {
  it('does not materialize until enabled and retains local changes', () => {
    expect(store.getState().enabled).toBe(false)
    store.setEnabled(false)
    expect(existsSync(join(root, 'Bot'))).toBe(false)
    expect(existsSync(home)).toBe(false)
    store.setEnabled(true)
    for (const path of ['SOUL.md', '记忆/工作规则.md', '记忆/经验卡', '记忆/复盘日志', '督导事务'])
      expect(existsSync(join(root, 'Bot', path))).toBe(true)
    for (const file of ['state.json', 'sessions.json'])
      expect(statSync(join(data, file)).mode & 0o777).toBe(0o600)
    expect(statSync(data).mode & 0o777).toBe(0o700)
    writeFileSync(join(root, 'Bot', 'SOUL.md'), '人写的规则')
    store.setEnabled(true)
    expect(store.readMarkdown('SOUL.md')).toBe('人写的规则')
    renameSync(root, root + '-old')
    mkdirSync(root)
    expect(() => new BotProjectStateStore(home, 'project-1', root).getState()).toThrow('身份')
  })
  it('writes only the local Git exclude once', () => {
    store.setEnabled(true)
    mkdirSync(join(root, '.git', 'info'), { recursive: true })
    const path = join(root, '.git', 'info', 'exclude')
    writeFileSync(path, '# local')
    expect(store.excludeFromGit()).toBe(true)
    expect(store.excludeFromGit()).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe('# local\n/Bot/\n')
    expect(existsSync(join(root, '.gitignore'))).toBe(false)
  })
  it('reports secrets without echoing or overwriting Markdown', () => {
    store.setEnabled(true)
    const secret = 'sk-ant-api03-' + 'a'.repeat(28)
    writeFileSync(task, ledger + '\n' + secret)
    const result = store.readTask(file)
    expect(result).toMatchObject({
      readOnly: true,
      error: {
        file,
        line: ledger.split('\n').length + 1,
        code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE',
      },
    })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(readFileSync(task, 'utf8')).toBe(ledger + '\n' + secret)
    writeFileSync(join(root, 'Bot', 'SOUL.md'), '# 规则\n' + secret)
    expect(() => store.readMarkdown('SOUL.md')).toThrow(
      expect.objectContaining({ line: 2, code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE' }),
    )
  })
  it('binds confirmation to the reviewed bytes, commands and write scopes', () => {
    store.setEnabled(true)
    writeFileSync(task, ledger)
    expect(store.readTask(file)).toMatchObject({
      readOnly: true,
      error: { code: 'PRIVILEGE_ESCALATION_BLOCKED' },
    })
    store.confirmTask(file, hash(ledger))
    expect(store.readTask(file).readOnly).toBe(false)
    for (const value of [
      ledger.replace('pnpm test', 'pnpm run build'),
      ledger.replace('inplace-locked', 'worktree'),
    ]) {
      writeFileSync(task, value)
      expect(store.readTask(file)).toMatchObject({
        readOnly: true,
        error: { code: 'PRIVILEGE_ESCALATION_BLOCKED' },
      })
      expect(() => store.confirmTask(file, hash(ledger))).toThrow('重新确认')
      expect(readFileSync(task, 'utf8')).toBe(value)
    }
  })
  it('rejects links at directory, task, control file and Git boundaries', () => {
    symlinkSync(home, join(root, 'Bot'))
    expect(() => store.setEnabled(true)).toThrow()
    renameSync(join(root, 'Bot'), join(root, 'link'))
    store.setEnabled(true)
    symlinkSync(join(data, 'state.json'), task)
    expect(store.readTask(file)).toMatchObject({ readOnly: true, error: { code: 'UNSAFE_PATH' } })
    symlinkSync(data, join(root, '.git'))
    expect(() => store.excludeFromGit()).toThrow()
    renameSync(join(data, 'sessions.json'), join(data, 'saved'))
    symlinkSync(join(data, 'saved'), join(data, 'sessions.json'))
    writeFileSync(join(root, 'Bot', '督导事务', 'other.bot.md'), ledger)
    store.confirmTask('other.bot.md', hash(ledger))
    expect(() => store.createManagedSession('other.bot.md', 'S1')).toThrow()
  })
  it('keeps invalid external edits untouched and revokes dispatch on takeover', () => {
    store.setEnabled(true)
    writeFileSync(task, ledger)
    const pending = store.readTask(file)
    expect(pending.hash).toBe(hash(ledger))
    store.confirmTask(file, pending.hash)
    const id = store.createManagedSession(file, 'S1')
    const broken = ledger.replace('running', 'illegal')
    writeFileSync(task, broken)
    expect(() => store.pauseOnUserTakeover(id)).not.toThrow()
    expect(store.getManagedSession(id)).toMatchObject({
      generation: 1,
      pausedAt: expect.any(String),
    })
    expect(readFileSync(task, 'utf8')).toBe(broken)
    expect(store.readTask(file)).toMatchObject({
      readOnly: true,
      error: { line: 5, file, code: 'INVALID_LEDGER' },
    })
    writeFileSync(task, ledger)
    expect(() => store.assertDispatchable(id)).toThrow()
  })
  it.each([
    ['missing', undefined],
    ['secret', ledger + '\nBearer ' + 'a'.repeat(24)],
    ['identity mismatch', ledger.replace('project-task', 'different-task')],
    ['terminal', ledger.replace('running', 'done')],
    ['invalid transition', ledger.replace('running', 'draft')],
  ])('fences without replacing a %s ledger', (_, edited) => {
    store.setEnabled(true)
    writeFileSync(task, ledger)
    store.confirmTask(file, hash(ledger))
    const id = store.createManagedSession(file, 'S1')
    if (edited === undefined) renameSync(task, task + '.moved')
    else writeFileSync(task, edited)
    store.pauseOnUserTakeover(id)
    expect(store.getManagedSession(id)).toMatchObject({
      generation: 1,
      pausedAt: expect.any(String),
    })
    expect(existsSync(task) ? readFileSync(task, 'utf8') : undefined).toBe(edited)
  })
  it('keeps the fence and the external edit when the ledger changes before rename', () => {
    store.setEnabled(true)
    writeFileSync(task, ledger)
    store.confirmTask(file, hash(ledger))
    const id = store.createManagedSession(file, 'S1')
    const serialize = ledgerFile.serializeBotSupervisionFile
    const edited = ledger + '\n追加内容'
    const spy = vi
      .spyOn(ledgerFile, 'serializeBotSupervisionFile')
      .mockImplementationOnce((document, patch) => {
        const result = serialize(document, patch)
        writeFileSync(task, edited)
        return result
      })
    try {
      store.pauseOnUserTakeover(id)
      expect(readFileSync(task, 'utf8')).toBe(edited)
      expect(store.getManagedSession(id)?.generation).toBe(1)
      expect(() => store.assertDispatchable(id)).toThrow()
    } finally {
      spy.mockRestore()
    }
  })
  it('prevents disable and re-enable from reviving pending dispatches', () => {
    store.setEnabled(true)
    writeFileSync(task, ledger)
    store.confirmTask(file, hash(ledger))
    const id = store.createManagedSession(file, 'S1')
    store.setEnabled(false)
    expect(() => store.assertDispatchable(id)).toThrow()
    store.setEnabled(true)
    expect(store.getManagedSession(id)?.generation).toBe(1)
  })
  it('persists the sibling generation fence and pauses the actual ledger', () => {
    store.setEnabled(true)
    writeFileSync(task, ledger)
    store.confirmTask(file, hash(ledger))
    const a = store.createManagedSession(file, 'S1'),
      b = store.createManagedSession(file, 'S1')
    expect(store.getManagedSession(a)).toMatchObject({ generation: 0, managedBy: 'bot' })
    store.pauseOnUserTakeover(a)
    const restored = new BotProjectStateStore(home, 'project-1', root)
    for (const id of [a, b]) {
      expect(restored.getManagedSession(id)).toMatchObject({
        generation: 1,
        pausedAt: expect.any(String),
      })
      expect(() => restored.assertDispatchable(id)).toThrow()
    }
    expect(restored.readTask(file)).toMatchObject({
      readOnly: false,
      document: { status: 'paused_by_user' },
    })
    expect(restored.getManagedSession('agent-default')).toBeUndefined()
  })
})

it('saves the exact ledger revision, previews changed commands and rejects stale or unsafe edits', () => {
  store.setEnabled(true)
  const id = store.createTask('检查', [])
  const [{ hash: revision, file: name }] = store.listTasks()
  const path = join(root, 'Bot', '督导事务', name)
  const source = readFileSync(path, 'utf8')
  const next = source.replace('verify_commands: []', 'verify_commands: ["node test.js"]')
  expect(() =>
    store.saveSource(id, revision, source.replace('status: draft', 'status: done')),
  ).toThrow()
  expect(() => store.saveSource(id, revision, 'invalid')).toThrow()
  store.saveSource(id, revision, next)
  expect(store.listTasks()[0]).toMatchObject({
    readOnly: true,
    preview: { verify_commands: ['node test.js'] },
  })
  expect(() => store.saveSource(id, revision, source)).toThrow()
  expect(readFileSync(path, 'utf8')).toBe(next)
  store.confirmTask(name, hash(next))
  expect(store.listTasks()[0].readOnly).toBe(false)
})
