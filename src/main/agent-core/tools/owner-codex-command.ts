import { z } from 'zod'
import type { ToolModule } from './types'

const input = z.object({ command: z.string().trim().min(1).max(16384) }).strict()

/** ToolHost owns authorization for both the host sandbox and app-server command endpoints. */
export const ownerCodexCommand: ToolModule = {
  name: 'owner_command',
  isVisible: (context) => !!context?.runOwnerCommand,
  tools: [
    {
      name: 'owner_command',
      description: '在本轮 Bot 工作目录运行 Codex 原生命令。越界路径需要用户逐次确认。',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string', minLength: 1, maxLength: 16384 } },
        required: ['command'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
  ],
  execute: async (_name, params, context) => {
    if (!context?.runOwnerCommand) throw Error('此运行没有原生命令执行器')
    return context.runOwnerCommand(
      input.parse(params).command,
      context.confirmationGranted === true,
      context.abortSignal,
    )
  },
}
