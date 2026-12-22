import { expect, it, vi } from 'vitest'
import { bindWebTabTurn, parseWebTabCall } from './codexhost-web-tab-call'
const ids = { threadId: 'thread', turnId: 'turn' }
const meta = {
  threadId: 'thread',
  callId: 'call',
  'x-codex-turn-metadata': { thread_id: 'thread', turn_id: 'turn' },
}
const read = parseWebTabCall(meta, { name: 'browser_extract', arguments: {} })
const click = parseWebTabCall(
  { ...meta, callId: 'click' },
  { name: 'browser_click', arguments: { ref: '8fea9bbd-9022-450f-8471-b86b12278cce' } },
)
function setup(mode: 'read' | 'operate' = 'operate') {
  const control = new AbortController()
  const execute = vi.fn(async () => 'ok')
  const isCurrent = vi.fn(() => true)
  return {
    control,
    execute,
    isCurrent,
    call: bindWebTabTurn({ ...ids, mode, signal: control.signal, isCurrent, execute }),
  }
}
it('只转交本轮标识与允许的操作，不信任远端提供的页面或选择器', async () => {
  expect(read).toEqual({
    ...ids,
    callId: 'call',
    operation: { name: 'browser_extract', arguments: {} },
  })
  expect(() => parseWebTabCall({ ...meta, threadId: 'elsewhere' }, read.operation)).toThrow()
  expect(() => parseWebTabCall({ threadId: 'thread', callId: 'x' }, read.operation)).toThrow()
  const { call, execute } = setup()
  for (const bad of [
    { threadId: 'foreign' },
    { turnId: 'next' },
    { tabId: 'x' },
    { operation: { name: 'browser_evaluate', arguments: {} } },
    { operation: { name: 'browser_click', arguments: { selector: 'body' } } },
  ]) {
    await expect(call({ ...read, ...bad })).rejects.toThrow()
  }
  expect(execute).not.toHaveBeenCalled()
})
it('只读轮次不允许点击，同一个调用编号只能使用一次', async () => {
  const { call, execute } = setup('read')
  await expect(call(click)).rejects.toThrow('查看')
  await expect(call(read)).resolves.toBe('ok')
  await expect(call(read)).rejects.toThrow('重复')
  expect(execute).toHaveBeenCalledTimes(1)
})
it('不重放结果未知的点击，也不排队并发动作', async () => {
  const { call, execute } = setup()
  execute.mockRejectedValueOnce(Error('unknown'))
  const first = call(click)
  await expect(call(read)).rejects.toThrow('上一个')
  await expect(first).rejects.toThrow('unknown')
  await expect(call(click)).rejects.toThrow('重复')
  await expect(call(read)).rejects.toThrow('重复')
  expect(execute).toHaveBeenCalledTimes(1)
})
it.each(['断线', '换页'])('%s 后丢弃正在读取的结果并拒绝新调用', async (reason) => {
  const { call, execute, isCurrent, control } = setup()
  const request = call(read)
  if (reason === '断线') control.abort()
  else isCurrent.mockReturnValue(false)
  await expect(request).rejects.toThrow('失效')
  await expect(call(click)).rejects.toThrow('失效')
  expect(execute).toHaveBeenCalledTimes(1)
})
