// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { WechatSettings } from './WechatSettings'
import { createWechatConnection, WechatConnectionContext } from './wechat-connection'

it('断开需要二次确认，取消或连接变化后原确认失效', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const inbox = vi.fn(async () => ({ kind: 'component', state: 'external' }))
  vi.stubGlobal('cclinkStudio', { wechat: { inbox } })
  const connection = createWechatConnection()
  connection.setState({ handle: 'first', status: '已连接' })
  const host = document.createElement('div')
  const root = createRoot(host)
  const button = (text: string) =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
  const click = async (text: string) => {
    await act(async () => button(text)!.click())
  }
  try {
    await act(async () =>
      root.render(
        <WechatConnectionContext.Provider value={connection}>
          <WechatSettings />
        </WechatConnectionContext.Provider>,
      ),
    )
    await click('断开连接')
    await click('取消')
    expect(button('确认断开')).toBeUndefined()
    await click('断开连接')
    act(() => connection.setState({ handle: 'second' }))
    expect(button('确认断开')).toBeUndefined()
    await click('断开连接')
    expect(inbox).not.toHaveBeenCalled()
    await click('确认断开')
    expect(inbox).toHaveBeenCalledWith({ action: 'disconnect', handle: 'second' })
    expect(connection.getState().handle).toBe('')
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
