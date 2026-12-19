import { expect, it } from 'vitest'
import { homeErrorReason } from './home-error'

it('strips the IPC prefix and keeps only the first line of the reason', () => {
  expect(
    homeErrorReason(
      Error("Error invoking remote method 'workspaceState:homeFile': Error: 本机 Agent 尚未就绪"),
    ),
  ).toBe('本机 Agent 尚未就绪')
  expect(homeErrorReason(Error('提炼超时，请重试\n    at foo'))).toBe('提炼超时，请重试')
  expect(homeErrorReason(undefined)).toBe('未知错误')
  expect(homeErrorReason(Error('x'.repeat(300)))).toHaveLength(161)
})
