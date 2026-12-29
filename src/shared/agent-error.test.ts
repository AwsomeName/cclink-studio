import { expect, it } from 'vitest'
import { unwrapRemoteIpcErrorMessage } from './agent-error'
it('removes nested Electron wrappers without changing message content', () => {
  const error = new Error(
    "Error invoking remote method 'send': Error: Error invoking remote method 'other': TypeError: 模型无效",
  )
  expect(unwrapRemoteIpcErrorMessage(error)).toBe('模型无效')
  expect(unwrapRemoteIpcErrorMessage('发送失败: ' + error.message)).toBe('发送失败: 模型无效')
  expect(unwrapRemoteIpcErrorMessage('original Error: message')).toBe('original Error: message')
})

it('R2 removes simulated session parameters and authorization values before truncation', () => {
  for (const raw of [
    '401 https://local:MOCK_PASSWORD@localhost/mcp?session=MOCK_PARAM',
    'Authorization: Bearer MOCK_AUTH',
    'token=MOCK_TOKEN',
    '{"sessionId":"MOCK_ID"}',
  ]) {
    const clean = unwrapRemoteIpcErrorMessage(raw)
    expect(clean).not.toContain('MOCK_')
    expect(unwrapRemoteIpcErrorMessage(clean)).toBe(clean)
  }
})
