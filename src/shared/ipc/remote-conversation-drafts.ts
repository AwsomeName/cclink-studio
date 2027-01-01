import { z } from 'zod'
import { remoteWorkspaceRef, workspaceRefKey } from '../workspace-ref'
import { remoteWorkspaceRefSchema } from './remote-workspace-ref-schema'
import { boundedIdentifierSchema } from './bounded-text-schema'
import {
  MAX_REMOTE_DRAFT_STORE_BYTES as MAX_STORE_BYTES,
  MAX_REMOTE_DRAFT_TEXT_BYTES as MAX_TEXT_BYTES,
} from './remote'

const MAX_ENTRIES = 500
const utf8 = new TextEncoder()
const text = z
  .string()
  .refine((value) => value.length <= MAX_TEXT_BYTES && utf8.encode(value).length <= MAX_TEXT_BYTES)
const id = boundedIdentifierSchema(256)
const attachments = {
  missingImages: z.boolean().optional(),
  missingTerminal: z.boolean().optional(),
}
const draft = z.object({ text, ...attachments }).strict()
const message = z
  .object({
    id: z.string().uuid(),
    content: text,
    wireContent: text.optional(),
    ...attachments,
    needsReview: z.boolean().optional(),
  })
  .strict()
const entry = z
  .object({
    key: z.string().min(1).max(32768),
    endpointId: id,
    draft: draft.optional(),
    items: z.array(message).max(22),
    epoch: id.optional(),
    held: z
      .object({
        messageId: z.union([z.literal(''), id]),
        queueId: z.string().uuid().optional(),
        submitted: draft.optional(),
        unsent: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export type SavedRemoteComposer = z.infer<typeof entry>
export type SavedRemoteDraft = z.infer<typeof draft>
export type RemoteConversationSnapshot = { version: 1; entries: SavedRemoteComposer[] }
export type RemoteDraftScope = { transport: 'codexhost' } | { transport: 'cclink'; account: string }
export type RemoteDraftRequest = RemoteDraftScope & { snapshot?: RemoteConversationSnapshot }

// Inverse of remoteAgentComposerKey. Do not store labels, profiles or connection objects.
export function cloudComposerTarget(key: string) {
  const [workspace, path, sessionId] = z
    .tuple([z.string(), z.string(), id.nullable()])
    .parse(JSON.parse(key))
  const [, endpoint, root] = /^cclink:\/\/([^/]+)\/([^/]+)$/.exec(workspace) ?? []
  const ref = remoteWorkspaceRef({
    endpointId: decodeURIComponent(endpoint),
    workspaceId: decodeURIComponent(root),
    path,
  })
  if (
    !endpoint ||
    !root ||
    workspaceRefKey(ref) !== workspace ||
    !remoteWorkspaceRefSchema.safeParse(ref).success
  )
    throw Error('远程会话草稿来源无效')
  return { ref, sessionId }
}

type Transport = RemoteDraftScope['transport']
export type RemoteDraftRead = RemoteConversationSnapshot & { skippedEntries?: number }
export const conversationEnvelope = z
  .object({ version: z.literal(1), entries: z.array(z.unknown()) })
  .strict()

function composerSchema(transport: Transport) {
  return entry.refine((row) => {
    if (new Set(row.items.map((i) => i.id)).size !== row.items.length) return false
    try {
      if (transport === 'codexhost')
        return (
          /^ch1:[\w-]{43}$/.test(row.key) ||
          (row.key.startsWith('new:codexhost://' + encodeURIComponent(row.endpointId) + '/') &&
            !row.items.length)
        )
      return !row.held && cloudComposerTarget(row.key).ref.endpointId === row.endpointId
    } catch {
      return false
    }
  }, '远程会话草稿归属无效')
}

export function conversationSnapshotSchema(transport: Transport) {
  return z
    .object({ version: z.literal(1), entries: z.array(composerSchema(transport)).max(MAX_ENTRIES) })
    .strict()
    .refine(
      ({ entries }) => new Set(entries.map((row) => row.key)).size === entries.length,
      '远程会话草稿重复',
    )
}

// Apply the same rules before IPC and on recovery. Keep a composer and its ordered queue together.
export function partitionComposers(
  transport: Transport,
  rows: unknown[],
  skip: (index: number, reason: string) => void,
) {
  const schema = composerSchema(transport)
  const snapshot: RemoteConversationSnapshot = { version: 1, entries: [] }
  const keys = new Set<string>()
  let bytes = utf8.encode(JSON.stringify(snapshot)).length
  for (const [index, input] of rows.entries()) {
    if (keys.size >= MAX_ENTRIES) {
      skip(index, '超过 500 个输入区')
      continue
    }
    const parsed = schema.safeParse(input)
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.at(-1)
      skip(
        index,
        field === 'endpointId'
          ? '主机信息缺失或无效'
          : field === 'items'
            ? '队列无效或超过 22 条'
            : field === 'text' || field === 'content' || field === 'wireContent'
              ? '内容无效或超过 2 MiB'
              : '格式或归属无效',
      )
      continue
    }
    const row = parsed.data
    if (keys.has(row.key)) {
      skip(index, '输入区重复')
      continue
    }
    const size = utf8.encode(JSON.stringify(row)).length + (keys.size ? 1 : 0)
    if (bytes + size > MAX_STORE_BYTES) {
      skip(index, '存档超过 16 MiB')
      continue
    }
    keys.add(row.key)
    bytes += size
    snapshot.entries.push(row)
  }
  return snapshot
}

export const remoteDraftRequestSchema = z.discriminatedUnion('transport', [
  z
    .object({
      transport: z.literal('codexhost'),
      snapshot: conversationSnapshotSchema('codexhost').optional(),
    })
    .strict(),
  z
    .object({
      transport: z.literal('cclink'),
      account: id,
      snapshot: conversationSnapshotSchema('cclink').optional(),
    })
    .strict(),
])
