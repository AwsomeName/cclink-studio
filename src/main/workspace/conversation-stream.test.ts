import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { CONVERSATION_CHUNK_BYTES as size } from '../../shared/ipc/workspace-state'
import { conversationJsonParts } from '../../shared/conversation-json'
import { ConversationChunks } from './conversation-chunks'
import { readConversationJson } from './conversation-json-file'
import {
  conversationFilePath,
  readConversationBody,
  writeConversationBody,
} from './conversation-body-store'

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
      const part = await transport.read(sender, job.token, sequence, (workspace) => {
        if (workspace !== dir) throw Error('scope')
      })
      if (part.last) break
      sums[part.index]!.update(part.text)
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
