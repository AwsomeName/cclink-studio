import { z } from 'zod'

// Inline suggestions are plain user text. Avoid commands, invisible controls and sensitive actions.
export function safeSuggestion(text: string): boolean {
  return (
    text.length <= 240 &&
    !/^[/@!]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) &&
    !/发布|推送|删除|付款|支付|转账|授权|批准|确认提交|\b(?:publish|deploy|delete|pay|approve|git push)\b/i.test(
      text,
    )
  )
}

const id = z.string().min(1).max(512)
export const savedPromptSuggestion = z.object({
  workspaceKey: z.string().min(1).max(8192),
  conversationId: id,
  runId: id,
  runtime: id,
  suggestion: z.string().trim().min(1).refine(safeSuggestion),
})
