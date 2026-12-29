import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { CONVERSATION_CHUNK_BYTES as size } from '../../shared/ipc/workspace-state'
import { conversationJsonParts } from '../../shared/conversation-json'
import { ConversationChunks } from './conversation-chunks'
import { ConversationText, readConversationJson } from './conversation-json-file'
import {
  conversationFilePath,
  readConversationBody,
  writeConversationBody,
} from './conversation-body-store'

it('batches fragmented history without mixing files, changing field order or accepting a stale read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-fragments-'))
  const transport = new ConversationChunks()
  const sender = new EventEmitter() as unknown as WebContents
  const scope = { sender, workspace: dir, owner: null }
  const files = ['a', 'b'].map((id) => join(dir, id))
  const payload = (file: string, i: number) => file + i + '字🙂\0"\\\n' + 'x'.repeat(4800)
  async function project() {
    const conversations: Record<string, unknown> = {}
    for (const path of files) {
      const handle = await open(path, 'r')
      try {
        const data = (await readConversationJson(handle, path)) as { conversation: unknown }
        conversations[path] = data.conversation
      } finally {
        await handle.close()
      }
    }
    const snapshot = transport.project(scope, {
      version: 1,
      workspaceId: 'w',
      workspaceKey: dir,
      workspacePath: dir,
      ownerKey: null,
      updatedAt: 1,
      sections: { agentConversations: { conversations } },
    })
    return { conversations, job: snapshot.conversationRead! }
  }
  try {
    for (const path of files) {
      const content = Array.from({ length: 1650 }, (_, i) => ({ text: payload(path, i) }))
      await writeFile(path, JSON.stringify({ conversation: { messages: [{ content }] } }))
    }
    const { conversations, job } = await project()
    expect(job.count).toBe(3300)
    const values = new Map<string, string>()
    for (let seq = 0; ; seq++) {
      const batch = await transport.read(sender, job.token, seq, () => {})
      expect(seq).toBeLessThan(24)
      expect(batch.parts.length).toBeLessThanOrEqual(512)
      for (const { index, text } of batch.parts) values.set(job.token + ':' + index, text)
      if (batch.last) break
    }
    for (const path of files) {
      const { messages } = conversations[path] as { messages: { content: { text: string }[] }[] }
      expect(
        messages[0]!.content.every(({ text }, i) => values.get(text) === payload(path, i)),
      ).toBe(true)
    }
    const interrupted = (await project()).job
    await transport.read(sender, interrupted.token, 0, () => {})
    for (const path of files) await writeFile(path, '{}')
    await expect(transport.read(sender, interrupted.token, 1, () => {})).rejects.toThrow(
      '文件已变化',
    )
    expect(sender.listenerCount('destroyed')).toBe(0)
  } finally {
    transport.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

it('reads a streamed merge with both retained ranges and new escaped strings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-mixed-'))
  try {
    const original = '历史🙂'.repeat(900000)
    const latest = 'new"\\\n🙂'.repeat(40000)
    const messages = [{ id: 'first', rawText: original }]
    await writeConversationBody(dir, 'c', null, { id: 'c', messages })
    const first = await readConversationBody(dir, 'c', null, { deferText: true })
    if (first.status !== 'ok') throw Error('missing primary')
    const next = {
      id: 'c',
      messages: [...(first.conversation.messages as unknown[]), { id: 'last', rawText: latest }],
    }
    await writeConversationBody(dir, 'c', null, next, first.conversation)
    const saved = await readConversationBody(dir, 'c', null)
    if (saved.status !== 'ok' || saved.source !== 'primary') throw Error('missing update')
    const restored = saved.conversation.messages as typeof messages
    expect(restored[0]?.rawText === original).toBe(true)
    expect(restored[1]?.rawText === latest).toBe(true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reparses an indexed write if the bytes change under the same file stamp', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-reread-'))
  try {
    const path = conversationFilePath(dir, 'c')
    const rawText = 'prefix-' + '文🙂'.repeat(1300000)
    await writeConversationBody(dir, 'c', null, { id: 'c', messages: [{ id: 'm', rawText }] })
    const first = await readConversationBody(dir, 'c', null, { deferText: true })
    if (first.status !== 'ok') throw Error('missing primary')
    await writeConversationBody(dir, 'c', null, first.conversation, first.conversation)
    const handle = await open(path, 'r+')
    try {
      const stamp = await handle.stat({ bigint: true })
      const header = Buffer.alloc(512)
      await handle.read(header, 0, header.length, 0)
      const offset = header.indexOf('prefix-')
      expect(offset).toBeGreaterThan(0)
      // Break JSON inside the skipped range while simulating a coarse filesystem clock.
      await handle.write('"', offset)
      vi.spyOn(handle, 'stat').mockResolvedValueOnce(stamp)
      const read = vi.spyOn(handle, 'read')
      await expect(readConversationJson(handle, path)).rejects.toThrow(SyntaxError)
      expect(read).toHaveBeenNthCalledWith(1, expect.any(Buffer), 0, 1024 * 1024, 0)
    } finally {
      await handle.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps the backup when a legacy read accepts a primary bound to another project', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-backup-identity-'))
  try {
    const path = conversationFilePath(dir, 'c')
    const body = (rawText: string) => ({ id: 'c', messages: [{ id: 'one', rawText }] })
    await writeConversationBody(dir, 'c', 'bound', body('original'))
    await writeConversationBody(dir, 'c', 'bound', body('newer'))
    const backup = await readFile(path + '.bak', 'utf8')
    const legacy = await readConversationBody(dir, 'c', null, {
      deferText: true,
      allowNullProjectId: true,
    })
    if (legacy.status !== 'ok') throw Error('missing legacy primary')
    await writeConversationBody(
      dir,
      'c',
      null,
      body('x'.repeat(2 * 1024 * 1024)),
      legacy.conversation,
    )
    expect(await readFile(path + '.bak', 'utf8')).toBe(backup)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('does not promote a damaged primary over the backup after a verified merge read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-backup-version-'))
  try {
    const path = conversationFilePath(dir, 'c')
    const initial = { id: 'c', messages: [{ id: 'one', rawText: 'original' }] }
    const updated = { id: 'c', messages: [{ id: 'one', rawText: 'x'.repeat(2 * 1024 * 1024) }] }
    await writeConversationBody(dir, 'c', null, initial)
    const first = await readConversationBody(dir, 'c', null, { deferText: true })
    if (first.status !== 'ok') throw Error('missing primary')
    await writeConversationBody(dir, 'c', null, updated, first.conversation)
    const previous = await readConversationBody(dir, 'c', null, { deferText: true })
    if (previous.status !== 'ok') throw Error('missing update')
    await writeFile(path, '{broken')
    await writeConversationBody(dir, 'c', null, updated, previous.conversation)
    expect(JSON.parse(await readFile(path + '.bak', 'utf8')).conversation).toEqual(initial)
    expect(JSON.parse(await readFile(path, 'utf8')).conversation).toEqual(updated)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('streams a message beyond the old 128 MiB ceiling, including replay from backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-conversation-stream-'))
  const transport = new ConversationChunks()
  const sender = new EventEmitter() as unknown as WebContents
  const scope = { sender, workspace: dir, owner: null }
  const file = conversationFilePath(dir, 'c')
  try {
    // Constant-memory fixture. Never concatenate all fields into a single JSON string.
    const blocks = process.env.CCLINK_LARGE_CONVERSATION_STRESS === '1' ? 136 : 33
    const head = Buffer.from(
      '{"conversations":{"c":{"id":"c","messages":[{"id":"m","role":"assistant","content":[',
    )
    const tail = Buffer.from(
      ']}]}},"conversationOrder":["c"],"activeConversationId":"c","schemaVersion":2}',
    )
    const start = Buffer.from('{"type":"tool_result","content":"')
    const end = Buffer.from('"}')
    const count = blocks * size + tail.length
    const id = randomUUID()
    const commit = async (value: unknown) => {
      const { conversations } = value as { conversations: { c: Record<string, unknown> } }
      await writeConversationBody(dir, 'c', null, conversations.c)
    }
    const hash = createHash('sha256')
    const middle = Buffer.alloc(size, 97)
    for (let i = 0; i < blocks; i++) {
      const part = Buffer.from(middle)
      if (!i) {
        head.copy(part)
        start.copy(part, head.length)
      } else {
        end.copy(part)
        part[end.length] = 44
        start.copy(part, end.length + 1)
      }
      // Split an escaped control code immediately before a disk block boundary.
      part.write('\\u0000🙂\\\\\\"', 256 * 1024 - 3)
      if (i === blocks - 1) end.copy(part, part.length - end.length)
      hash.update(part)
      const ack = await transport.receive(
        scope,
        { transferId: id, offset: i * size, totalBytes: count, data: part },
        commit,
      )
      expect(ack).toEqual({ receivedBytes: (i + 1) * size })
    }
    expect(await readConversationBody(dir, 'c', null)).toMatchObject({ status: 'missing' })
    hash.update(tail)
    expect(
      await transport.receive(
        scope,
        { transferId: id, offset: blocks * size, totalBytes: count, data: tail },
        commit,
      ),
    ).toEqual({ success: true })
    expect((await stat(file)).size).toBeGreaterThan(128 * 1024 * 1024)
    const saved = await readConversationBody(dir, 'c', null, { deferText: true })
    if (saved.status !== 'ok') throw Error('missing body')
    await writeConversationBody(dir, 'c', null, { ...saved.conversation, title: 'after' })
    await writeFile(file, '{')
    const backup = await readConversationBody(dir, 'c', null, { deferText: true })
    if (backup.status !== 'ok') throw Error('missing backup')
    expect(backup.source).toBe('backup')
    const section = { conversations: { c: backup.conversation } }
    const projected = transport.project(scope, {
      version: 1,
      workspaceId: 'w',
      workspaceKey: dir,
      workspacePath: dir,
      ownerKey: null,
      updatedAt: 1,
      sections: { agentConversations: section },
    })
    const job = projected.conversationRead!
    expect(job.count).toBe(blocks)
    expect(JSON.stringify(projected).length).toBeLessThan(64 * 1024)
    await expect(transport.read({} as WebContents, job.token, 0, () => {})).rejects.toThrow()
    const sums = Array.from({ length: blocks }, () => createHash('sha256'))
    const chunks = (section.conversations.c.messages as { content: { content: string }[] }[])[0]!
      .content
    const order = chunks.map((b) => Number(b.content.split(':')[1]))
    for (let sequence = 0; ; sequence++) {
      const batch = await transport.read(sender, job.token, sequence, (workspace) => {
        if (workspace !== dir) throw Error('scope')
      })
      for (const part of batch.parts) sums[part.index]!.update(part.text)
      if (batch.last) break
    }
    const expected = createHash('sha256')
    expected.update(head)
    // Re-create the original byte stream one field at a time, verifying decoded text too.
    const original = hash.digest('hex')
    for (let i = 0; i < blocks; i++) {
      const from = i ? end.length + 1 + start.length : head.length + start.length
      const to = i === blocks - 1 ? size - end.length : size
      const encoded = Buffer.alloc(size, 97)
      encoded.write('\\u0000🙂\\\\\\"', 256 * 1024 - 3)
      const text = JSON.parse('"' + encoded.subarray(from, to).toString() + '"')
      expect(sums[order[i]!]!.digest('hex')).toBe(createHash('sha256').update(text).digest('hex'))
      if (i) expected.update('"},')
      expected.update(start).update(encoded.subarray(from, to))
    }
    expect(expected.update(end).update(tail).digest('hex')).toBe(original)
    expect(sender.listenerCount('destroyed')).toBe(0)
  } finally {
    transport.dispose()
    await rm(dir, { recursive: true, force: true })
  }
}, 60000)

it('round trips split unicode, escapes and isolated surrogates with the ordinary file reader', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-conversation-escapes-'))
  try {
    const text = ('x'.repeat(128 * 1024 - 1) + '🙂\uD800\\\n"\0').repeat(66)
    const value = { id: 'c', messages: [{ id: 'a', content: [{ type: 'text', text }] }] }
    expect(Array.from(conversationJsonParts(value)).join('') === JSON.stringify(value)).toBe(true)
    await writeConversationBody(dir, 'c', null, value)
    const saved = await readConversationBody(dir, 'c', null)
    if (saved.status !== 'ok') throw Error('missing message')
    expect(JSON.stringify(saved.conversation.messages) === JSON.stringify(value.messages)).toBe(
      true,
    )
    const raw = await readFile(conversationFilePath(dir, 'c'), 'utf8')
    expect(JSON.parse(raw).conversation.messages[0].content[0].text === text).toBe(true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('validates the actual IDs after a long message pushes metadata out of line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-conversation-ids-'))
  try {
    const id = 'c'.repeat(100)
    const messages = [{ id: 'm', content: Array<string>(400).fill('x'.repeat(4096)) }]
    const read = async (actual: string, order: string) => {
      const file = await open(join(dir, 'data'), 'w+')
      try {
        await file.writeFile(
          JSON.stringify({
            conversations: { [id]: { messages, id: actual, messageOrder: [order] } },
          }),
        )
        return await readConversationJson(file)
      } finally {
        await file.close()
      }
    }
    await expect(read(id, 'm')).resolves.toMatchObject({ conversations: { [id]: { id } } })
    await expect(read(id + 'x', 'm')).rejects.toThrow()
    await expect(read(id, 'x'.repeat(1025))).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps long object keys intact after many small string values fill the inline budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-conversation-keys-'))
  try {
    const key = '\x01'.repeat(1024)
    const content = [
      {
        type: 'tool_result',
        input: [...Array<string>(400).fill('z'.repeat(4096)), { [key]: 'value' }],
        content: 'x'.repeat(7 * 1024 * 1024),
      },
    ]
    const value = { id: 'c', messages: [{ id: 'm', content }] }
    expect(Array.from(conversationJsonParts(value)).join('') === JSON.stringify(value)).toBe(true)
    await writeConversationBody(dir, 'c', null, value)
    const saved = await readConversationBody(dir, 'c', null)
    if (saved.status !== 'ok') throw Error('missing message')
    expect(JSON.stringify(saved.conversation.messages) === JSON.stringify(value.messages)).toBe(
      true,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('perf D2 measures independent cold and hot 16 MiB reads and verifies every deferred download', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-json-perf-'))
  try {
    const rawText = 'x'.repeat(16 * 1024 * 1024)
    const json = JSON.stringify({ conversation: { id: 'c', messages: [{ rawText }] } })
    const samples = []
    for (let round = 0; round < 5; round++) {
      const path = join(dir, String(round))
      await writeFile(path, json)
      const fields: ConversationText[] = []
      for (let pass = 0; pass < 3; pass++) {
        const handle = await open(path, 'r')
        try {
          const read = vi.spyOn(handle, 'read')
          const start = performance.now()
          const cpu = process.threadCpuUsage()
          const value = (await readConversationJson(handle, path, true)) as {
            conversation: { messages: { rawText: ConversationText }[] }
          }
          const { user, system } = process.threadCpuUsage(cpu)
          const ms = performance.now() - start
          // FileHandle.read has multiple overloads. The parser uses the positional one.
          const calls: readonly unknown[][] = read.mock.calls
          const indexed = calls[0]![2] === 1024 * 1024
          expect(calls.reduce((sum, call) => sum + Number(call[2]), 0)).toBe(json.length)
          samples.push({ pass, indexed, cpu: (user + system) / 1000, ms })
          fields.push(value.conversation.messages[0]!.rawText)
          read.mockRestore()
        } finally {
          await handle.close()
        }
      }
      for (const field of fields) {
        const pieces: string[] = []
        for await (const batch of ConversationText.download([field]))
          for (const part of batch.parts) pieces.push(part.text)
        expect(pieces.join('') === rawText).toBe(true)
      }
    }
    console.info('perf D2', JSON.stringify(samples))
    expect(samples.filter((sample) => sample.indexed)).toHaveLength(0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 60000)
