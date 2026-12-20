import { z } from 'zod'

export const WECHAT_PAGE_SIZE = 100
const handle = z.string().uuid()
const identity = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^-\s\x00-\x1f][^\s\x00-\x1f]*$/)
export const inboxRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('inspect') }).strict(),
  z.object({ action: z.literal('locate') }).strict(),
  z.object({ action: z.literal('connect') }).strict(),
  z.object({ action: z.literal('disconnect'), handle }).strict(),
  z.object({ action: z.literal('contacts'), handle }).strict(),
  z.object({ action: z.literal('sessions'), handle }).strict(),
  z.object({ action: z.literal('members'), handle, id: identity }).strict(),
  z
    .object({
      action: z.literal('history'),
      handle,
      id: identity,
      offset: z.number().int().min(0).max(1000000),
    })
    .strict(),
])
export type InboxRequest = z.infer<typeof inboxRequest>
export interface WxContact {
  id: string
  name: string
}
export interface WxSession extends WxContact {
  group: boolean
  unread: number
  time: number
  summary: string
}
export interface WxMember extends WxContact {
  nickname: string
  contact: string
  owner: boolean
}
export interface WxMessage {
  id: string
  time: number
  sender: string
  senderId: string
  text: string
  type: string
}
export type InboxQuery = Extract<
  InboxRequest,
  { action: 'sessions' | 'contacts' | 'members' | 'history' }
>
export type InboxComponent = 'unavailable' | 'external' | 'managed' | 'install' | 'repair'
export type InboxResult =
  | { kind: 'component'; state: InboxComponent }
  | { kind: 'located'; path: string }
  | { kind: 'error'; message: string; disconnected?: boolean }
  | { kind: 'cancelled' | 'closed' }
  | { kind: 'connected'; handle: string }
  | { kind: 'sessions'; rows: WxSession[]; warning: string }
  | { kind: 'contacts'; rows: WxContact[]; warning: string }
  | { kind: 'members'; rows: WxMember[] }
  | { kind: 'history'; rows: WxMessage[]; warning: string; more: boolean }
