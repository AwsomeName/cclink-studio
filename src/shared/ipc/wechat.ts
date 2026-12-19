import { defineIpcCall } from './contract'
import type { InboxRequest, InboxResult } from '../wechat-inbox'

export interface WechatConvertResult {
  html?: string
  embeddedImages?: number
  warnings?: string[]
  error?: string
}

export interface WechatApiContract {
  inbox: (request: InboxRequest) => Promise<InboxResult>
  convert: (markdown: string, documentPath?: string) => Promise<WechatConvertResult>
}

export interface WechatConvertInput {
  markdown: string
  documentPath?: string
}

export const wechatIpc = {
  inbox: defineIpcCall<[request: InboxRequest], InboxResult>('wechat:inbox'),
  convert: defineIpcCall<[input: WechatConvertInput], WechatConvertResult>('wechat:convert'),
} as const
