import { z } from 'zod'
import { WECHAT_PAGE_SIZE, type InboxRequest, type InboxResult } from '../../shared/wechat-inbox'

export const DIRECTORY_LIMIT = 20000
export const SESSION_LIMIT = 5000
export type Query = Exclude<InboxRequest, { action: 'connect' | 'disconnect' }>
const id = z.string().min(1).max(256)
const contact = z.object({ username: id, display: z.string().max(2048) })
const member = contact.extend({
  group_nickname: z.string().max(2048).optional(),
  contact_display: z.string().max(2048).optional(),
  is_owner: z.boolean().optional(),
})
const time = z.number().int().nonnegative().max(8640000000000)
const session = z.object({
  username: id,
  chat: z.string(),
  chat_type: z.string(),
  unread: z.number().int(),
  timestamp: time,
  summary: z.string(),
})
const message = z.object({
  local_id: z.union([z.number().int(), id]),
  timestamp: time,
  sender: z.string(),
  sender_username: z.string().optional(),
  content: z.string(),
  type: z.string(),
})
const meta = z
  .object({ unknown_shards: z.array(z.unknown()).optional(), status: z.string().optional() })
  .nullish()

function warning(info: z.infer<typeof meta>): string {
  if (info?.unknown_shards?.length) return '本机有部分记录暂不可读，结果可能不完整'
  if (info?.status && /stale|partial|missing|unavailable|lag|incomplete/.test(info.status))
    return '数据源报告内容可能滞后，请刷新核对'
  return ''
}

export function queryArgs(q: Query): string[] {
  switch (q.action) {
    case 'sessions':
      return ['sessions', '--limit', String(SESSION_LIMIT), '--json']
    case 'contacts':
      return ['contacts', '--limit', String(DIRECTORY_LIMIT), '--json']
    case 'members':
      return ['members', q.id, '--json']
    case 'history':
      return [
        'history',
        q.id,
        '--limit',
        String(WECHAT_PAGE_SIZE + 1),
        '--offset',
        String(q.offset),
        '--json',
      ]
  }
}

// Only project fields used by the view. In particular, never forward raw metadata, paths or stderr.
export function parseInboxOutput(q: Query, value: unknown): InboxResult {
  switch (q.action) {
    case 'contacts': {
      const rows = z.array(contact).max(DIRECTORY_LIMIT).parse(value)
      return {
        kind: 'contacts',
        rows: rows.map((r) => ({ id: r.username, name: r.display || r.username })),
        warning: rows.length === DIRECTORY_LIMIT ? '联系人达到显示上限，列表可能不完整' : '',
      }
    }
    case 'members': {
      const rows = z.array(member).max(10000).parse(value)
      return {
        kind: 'members',
        rows: rows.map((r) => ({
          id: r.username,
          name: r.display || r.username,
          nickname: r.group_nickname || '',
          contact: r.contact_display || '',
          owner: !!r.is_owner,
        })),
      }
    }
    case 'sessions': {
      const data = z.object({ sessions: z.array(session).max(SESSION_LIMIT), meta }).parse(value)
      return {
        kind: 'sessions',
        rows: data.sessions
          .filter((s) => s.chat_type === 'private' || s.chat_type === 'group')
          .map((s) => ({
            id: s.username,
            name: s.chat || s.username,
            group: s.chat_type === 'group',
            unread: Math.max(0, s.unread),
            time: s.timestamp,
            summary: s.summary.slice(0, 300),
          })),
        warning:
          warning(data.meta) ||
          (data.sessions.length === SESSION_LIMIT ? '会话达到显示上限，列表可能不完整' : ''),
      }
    }
    case 'history': {
      const data = z
        .object({ username: id, messages: z.array(message).max(WECHAT_PAGE_SIZE + 1), meta })
        .parse(value)
      if (data.username !== q.id)
        return { kind: 'error', message: '返回的会话身份不匹配，已停止展示。' }
      // wx pages from newest, then returns each page in chronological order.
      const sorted = data.messages.sort(
        (a, b) => a.timestamp - b.timestamp || Number(a.local_id) - Number(b.local_id),
      )
      return {
        kind: 'history',
        more: sorted.length > WECHAT_PAGE_SIZE,
        warning: warning(data.meta),
        rows: sorted.slice(-WECHAT_PAGE_SIZE).map((m) => ({
          id: String(m.local_id),
          time: m.timestamp,
          sender: m.sender,
          senderId: m.sender_username || '',
          text: m.content,
          type: m.type,
        })),
      }
    }
  }
}
