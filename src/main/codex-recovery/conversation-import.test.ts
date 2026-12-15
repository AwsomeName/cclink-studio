import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  appendFileSync,
  renameSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { codexRolloutFiles } from '../usage/model-usage-codex-import'
import { CodexRecoveryService } from './codex-recovery-service'
import type { SavedConversationInput } from './compare'
import { parseClaudeTranscript } from './claude-transcript'

let root: string, folder: string, file: string, service: CodexRecoveryService
const saved = new Map<string, SavedConversationInput>()
let busy = false
const lines = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
function row(
  type: string,
  uuid: string,
  parentUuid: string | null,
  content: unknown,
  extra: Record<string, unknown> = {},
) {
  return {
    type,
    uuid,
    parentUuid,
    cwd: root,
    sessionId: 'demo',
    timestamp: 1000,
    message: { id: 'reply', content },
    ...extra,
  }
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'import-test-'))
  folder = join(root, 'projects', 'encoded')
  mkdirSync(folder, { recursive: true })
  mkdirSync(join(root, 'sessions'))
  file = join(folder, 'demo.jsonl')
  saved.clear()
  busy = false
  service = new CodexRecoveryService({
    codexHome: root,
    claudeConfigDir: root,
    readConversations: () => [...saved.values()],
    writeConversations: (_, items) => {
      for (const c of items) saved.set(c.id, c)
    },
    isConversationBusy: () => busy,
  })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('local conversation import', () => {
  it('streams zstd for Studio and external records without changing usage enumeration', async () => {
    const add = (id: string, originator: string, source: unknown, plain = false) => {
      const body = lines(
        { type: 'session_meta', payload: { id, originator, source, cwd: root }, timestamp: 1000 },
        { type: 'event_msg', payload: { type: 'user_message', message: 'hello' }, timestamp: 2000 },
      )
      const path = join(root, 'sessions', 'rollout-' + id + '.jsonl')
      if (plain) writeFileSync(path, body)
      writeFileSync(path + '.zst', zstdCompressSync(Buffer.from(body)))
    }
    add('desktop', 'Codex Desktop', 'vscode', true)
    add('cli', 'codex_cli_rs', 'cli')
    add('studio', 'cclink_studio', 'vscode')
    add('exec', 'codex_cli_rs', 'exec')
    add('sub', 'codex_cli_rs', { subagent: {} })
    add('identity', 'codexhost_identity_reader', 'cli')
    add('existing', 'codex_cli_rs', 'cli')
    saved.set('existing', { id: 'existing', sessionId: 'existing' })
    writeFileSync(join(root, 'sessions', 'rollout-bad.jsonl.zst'), 'broken')
    expect(await codexRolloutFiles(root)).toHaveLength(1)
    const scan = await service.scan(root)
    expect(scan.items.map((i) => i.threadId).sort()).toEqual([
      'codex:cli',
      'codex:desktop',
      'studio',
    ])
    expect(scan.hiddenCount).toBe(3)
    expect(scan.failedFiles).toBe(1)
    await service.apply(root, ['codex:cli', 'studio'])
    expect([...saved.values()].find((c) => c.importedFrom?.sessionId === 'cli')).toMatchObject({
      sessionId: null,
      createdAt: 1000,
      updatedAt: 2000,
    })
    expect((await service.scan(root)).items.map((i) => i.threadId)).toEqual(['codex:desktop'])
  })
  it('uses the starting cwd and last branch across compaction, retaining tools and notification follow-ups', async () => {
    const assistant = (id: string, parent: string, content: unknown) =>
      row('assistant', id, parent, content, { cwd: join(root, 'sub') })
    writeFileSync(
      file,
      'bad\n' +
        lines(
          { type: 'custom-title', customTitle: 'old' },
          row(
            'user',
            'u',
            null,
            '<command-name>foo</command-name><pasted_content>问</pasted_content><system-reminder>omit</system-reminder>',
          ),
          assistant('a', 'u', [
            { type: 'thinking', thinking: 'omit' },
            { type: 'text', text: '答' },
          ]),
          assistant('b', 'a', [
            { type: 'image' },
            { type: 'tool_use', id: 't', name: 'Read', input: {} },
          ]),
          row('user', 'r', 'b', [{ type: 'tool_result', tool_use_id: 't', content: 'done' }]),
          row('user', 'n', 'r', '<task-notification>omit</task-notification>'),
          assistant('c', 'n', '后续'),
          row('system', 'boundary', null, '', {
            logicalParentUuid: 'c',
            subtype: 'compact_boundary',
          }),
          row('user', 'summary', 'boundary', 'omit', { isCompactSummary: true }),
          row('user', 'bad', 'summary', 'abandoned'),
          row('user', 'new', 'summary', '新问题', { cwd: join(root, 'sub') }),
          { type: 'custom-title', customTitle: '最新标题' },
        ),
    )
    const parsed = await parseClaudeTranscript(file)
    expect(parsed).toMatchObject({ cwd: root, invalidLines: 1, title: '最新标题' })
    expect(parsed?.turns.map((t) => t.user.text)).toEqual(['问', '新问题'])
    expect(parsed?.turns[0]?.content).toEqual([
      { type: 'text', text: '答' },
      { type: 'tool_use', id: 't', name: 'Read', input: {} },
      { type: 'tool_result', tool_use_id: 't', content: 'done', is_error: false },
      { type: 'text', text: '后续' },
    ])
    for (const [id, extra] of Object.entries({
      sdk: { entrypoint: 'sdk-cli' },
      side: { isSidechain: true },
      other: { cwd: join(root, 'sub') },
    })) {
      writeFileSync(
        join(folder, id + '.jsonl'),
        lines(row('user', 'u', null, 'omit', { sessionId: id, ...extra })),
      )
    }
    expect(await service.scan(root)).toMatchObject({
      hiddenCount: 2,
      items: [{ source: 'claude', title: '最新标题', preselected: false }],
    })
  })
  it('completes a reply, appends, blocks a busy copy, forks after local chat and reimports after deletion', async () => {
    const ids = ['claude:demo']
    const apply = () => service.apply(root, ids)
    const scan = async () => (await service.scan(root)).items
    writeFileSync(file, lines(row('user', 'u', null, '问'), row('assistant', 'a', 'u', '答')))
    await apply()
    const id = [...saved.keys()][0]!
    expect(saved.get(id)).toMatchObject({
      sessionId: null,
      runtimeBinding: { kind: 'codex' },
      importedFrom: { source: 'claude', sessionId: 'demo', lastTurnId: 'u' },
    })
    expect(await scan()).toEqual([])
    appendFileSync(file, lines(row('assistant', 'b', 'a', '补充')))
    await apply()
    expect(saved.get(id)?.messages?.[1]?.content).toHaveLength(2)
    appendFileSync(file, lines(row('user', 'u2', 'b', '继续')))
    busy = true
    expect(await scan()).toMatchObject([{ kind: 'append', busy: true, preselected: false }])
    expect(await apply()).toMatchObject([{ status: 'busy' }])
    busy = false
    await apply()
    expect(saved.get(id)?.importedFrom?.lastTurnId).toBe('u2')
    const original = saved.get(id)!
    original.messages!.push({
      role: 'user',
      id: 'local',
      content: [{ type: 'text', text: '继续' }],
      timestamp: 1001,
    })
    expect(await scan()).toEqual([])
    appendFileSync(file, lines(row('user', 'u3', 'u2', '继续')))
    expect(await scan()).toMatchObject([{ kind: 'copy' }])
    await apply()
    expect(saved.size).toBe(2)
    expect(saved.get(id)).toBe(original)
    expect(await scan()).toEqual([])
    saved.clear()
    expect(await scan()).toMatchObject([{ kind: 'create' }])
    await apply()
    expect(saved.has(id)).toBe(false)
  })
})

describe('transcript regressions', () => {
  it('merges parallel siblings in file order without importing abandoned prompts', async () => {
    const tool = (id: string) => [{ type: 'tool_use', id, name: 'Read', input: {} }]
    const result = (id: string) => [{ type: 'tool_result', tool_use_id: id, content: id }]
    writeFileSync(
      file,
      lines(
        row('user', 'u', null, 'main'),
        row('assistant', 'a1', 'u', tool('one')),
        row('assistant', 'a2', 'a1', tool('two')),
        row('assistant', 'sibling', 'a1', 'progress'),
        row('user', 'r1', 'a1', result('one')),
        row('user', 'unused', 'a1', 'discard'),
        row('assistant', 'discard', 'unused', '', {
          message: { id: 'other', content: tool('abandoned') },
        }),
        row('user', 'bad', 'discard', result('abandoned')),
        row('user', 'r2', 'a2', result('two')),
        row('assistant', 'final', 'r2', 'done'),
      ),
    )
    const parsed = await parseClaudeTranscript(file)
    expect(parsed?.turns.map((t) => t.user.text)).toEqual(['main'])
    expect(parsed?.turns[0]?.content).toMatchObject([
      ...tool('one'),
      ...tool('two'),
      { text: 'progress' },
      ...result('one'),
      ...result('two'),
      { text: 'done' },
    ])
  })
  it('rejoins successive compact boundaries with missing logical parents', async () => {
    const boundary = (id: string) =>
      row('system', id, null, '', {
        subtype: 'compact_boundary',
        logicalParentUuid: 'missing-' + id,
      })
    writeFileSync(
      file,
      lines(
        row('user', 'first', null, 'first'),
        boundary('b1'),
        row('user', 'second', 'b1', 'second'),
        boundary('b2'),
        row('user', 'third', 'b2', 'third'),
      ),
    )
    expect((await parseClaudeTranscript(file))?.turns.map((t) => t.user.text)).toEqual([
      'first',
      'second',
      'third',
    ])
  })
  it('keeps the first reply when the record starts with a compaction summary', async () => {
    writeFileSync(
      file,
      lines(
        row('user', 's', null, 'summary', { isCompactSummary: true }),
        row('assistant', 'a', 's', 'first reply'),
        row('user', 'u', 'a', 'next'),
      ),
    )
    const turns = (await parseClaudeTranscript(file))?.turns
    expect(turns?.map((t) => t.user.text)).toEqual([
      '（更早的对话已压缩，原记录中没有保留）',
      'next',
    ])
    expect(turns?.[0]?.content).toEqual([{ type: 'text', text: 'first reply' }])
  })
  it('keeps the reply to an image without text in its own turn', async () => {
    writeFileSync(
      file,
      lines(
        row('user', 'u', null, 'first'),
        row('assistant', 'a', 'u', 'one'),
        row('user', 'i', 'a', [{ type: 'image', source: {} }]),
        row('assistant', 'b', 'i', 'two', { message: { id: 'second', content: 'two' } }),
      ),
    )
    expect(
      (await parseClaudeTranscript(file))?.turns.map((t) => [t.user.text, t.content.length]),
    ).toEqual([
      ['first', 1],
      ['（图片）', 1],
    ])
  })
  it('continues the previous Codex turn with unprompted replies but hides heartbeats', async () => {
    const turn = (id: string, text: string, prompt?: string) => [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: id } },
      ...(prompt
        ? [{ type: 'event_msg', payload: { type: 'user_message', message: prompt } }]
        : []),
      { type: 'event_msg', payload: { type: 'agent_message', message: text } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: id } },
    ]
    writeFileSync(
      join(root, 'sessions', 'rollout-auto.jsonl'),
      lines(
        {
          type: 'session_meta',
          payload: { id: 'auto', cwd: root, originator: 'Codex Desktop', source: 'vscode' },
        },
        ...turn('1', 'answer', 'question'),
        ...turn('2', '<heartbeat>\nquiet</heartbeat>'),
        ...turn('3', 'follow-up'),
      ),
    )
    await service.apply(root, ['codex:auto'])
    expect([...saved.values()][0]?.messages?.map((m) => m.content)).toEqual([
      [{ type: 'text', text: 'question' }],
      [
        { type: 'text', text: 'answer' },
        { type: 'text', text: 'follow-up' },
      ],
    ])
    expect((await service.scan(root)).items).toEqual([])
  })
  it('brings an archived copy back without moving its update time backwards', async () => {
    writeFileSync(file, lines(row('user', 'u', null, 'one')))
    await service.apply(root, ['claude:demo'])
    const copy = [...saved.values()][0]!
    Object.assign(copy, { archivedAt: 9000, updatedAt: 9000 })
    appendFileSync(file, lines(row('user', 'u2', 'u', 'two')))
    await service.apply(root, ['claude:demo'])
    expect(saved.get(copy.id)).toMatchObject({ archivedAt: null, updatedAt: 9001 })
  })
  it('follows a linked Claude projects folder', async () => {
    writeFileSync(file, lines(row('user', 'u', null, 'one')))
    renameSync(join(root, 'projects'), join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(root, 'projects'))
    expect((await service.scan(root)).items).toHaveLength(1)
  })
  it('does not rejoin a branch abandoned by editing the first message', async () => {
    writeFileSync(
      file,
      lines(
        row('user', 'old', null, 'old'),
        row('assistant', 'x', 'old', 'old reply'),
        row('user', 'new', null, 'new'),
      ),
    )
    expect((await parseClaudeTranscript(file))?.turns.map((t) => t.user.text)).toEqual(['new'])
  })
  it('uses the filename for fork identity from discovery through repeat import', async () => {
    const prefix = lines(row('user', 'u', null, 'original'))
    writeFileSync(file, prefix)
    writeFileSync(
      join(folder, 'fork.jsonl'),
      prefix + lines(row('user', 'v', 'u', 'new', { sessionId: 'fork' })),
    )
    const ids = ['claude:demo', 'claude:fork']
    expect((await service.scan(root)).items.map((i) => i.threadId).sort()).toEqual(ids)
    await service.apply(root, ids)
    expect([...saved.values()].map((c) => c.importedFrom?.sessionId).sort()).toEqual([
      'demo',
      'fork',
    ])
    expect((await service.scan(root)).items).toEqual([])
  })
  function codex() {
    const message =
      '<recommended_plugins>\nnoisy\n</recommended_plugins>\n# Files mentioned by the user:\n\n[notes.md](/synthetic/notes.md)\n\n## My request for Codex:\n总结一下'
    writeFileSync(
      join(root, 'sessions', 'rollout-id.jsonl'),
      lines(
        {
          type: 'session_meta',
          payload: { id: 'id', cwd: root, originator: 'codex_cli_rs', source: 'cli' },
        },
        { type: 'event_msg', payload: { type: 'user_message', message } },
      ),
    )
  }
  it('reads the last matching Codex index name despite damaged lines', async () => {
    codex()
    writeFileSync(
      join(root, 'session_index.jsonl'),
      lines({ id: 'id', thread_name: 'old', updated_at: 'later' }) +
        'bad\n' +
        lines(
          { id: 'id', thread_name: 'latest', updated_at: 'earlier' },
          { id: 'other', thread_name: 'other' },
        ) +
        '{',
    )
    expect(await service.scan(root)).toMatchObject({ failedFiles: 0, items: [{ title: 'latest' }] })
    await service.apply(root, ['codex:id'])
    expect([...saved.values()][0]?.title).toBe('latest')
  })
  it('uses the request as fallback title and retains mentioned paths only in the cleaned body', async () => {
    codex()
    expect((await service.scan(root)).items[0]?.title).toBe('总结一下')
    await service.apply(root, ['codex:id'])
    const user = JSON.stringify([...saved.values()][0]?.messages?.[0]?.content)
    expect(user).toContain('/synthetic/notes.md')
    expect(user).toContain('总结一下')
    expect(user).not.toMatch(/recommended_plugins|Files mentioned|My request|noisy/)
  })
  it('skips large opaque rows without severing attachment links', async () => {
    const data = 'payload'.repeat(20000)
    writeFileSync(
      file,
      lines(
        row('user', 'u', null, 'keep'),
        { type: 'api-request-blob', data },
        { type: 'api-request', data },
        { type: 'file-history-snapshot', data },
        { type: 'attachment', uuid: 'attachment', parentUuid: 'u' },
        row('assistant', 'a', 'attachment', 'reply'),
      ),
    )
    const parse = vi.spyOn(JSON, 'parse')
    try {
      const parsed = await parseClaudeTranscript(file)
      expect(parsed?.turns[0]?.content).toEqual([{ type: 'text', text: 'reply' }])
      expect(parse.mock.calls.filter(([s]) => s.length > 100000).length).toBe(0)
    } finally {
      parse.mockRestore()
    }
  })
})
