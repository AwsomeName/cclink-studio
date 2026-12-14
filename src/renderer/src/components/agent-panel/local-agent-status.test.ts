import { expect, it } from 'vitest'
import { localAgentStatus } from './local-agent-status'

it.each([
  ['disconnected', undefined, false, 'idle', '空闲'],
  ['disconnected', 'completed', false, 'idle', '空闲'],
  ['disconnected', 'runtime-unavailable', false, 'unavailable', '未连接'],
  ['streaming', 'runtime-unavailable', false, 'working', '思考中...'],
  ['connected', null, false, 'ready', '已就绪'],
  ['connecting', null, false, 'connecting', '连接中...'],
  ['error', 'error', false, 'unavailable', '运行失败'],
  ['error', 'error', true, 'unavailable', '压缩失败'],
] as const)('maps %s / %s / compactionFailed=%s', (backend, reason, failed, tone, label) => {
  expect(localAgentStatus(backend, reason, failed)).toEqual({
    tone,
    label,
    detail: `本地 Agent ${label}`,
  })
})
