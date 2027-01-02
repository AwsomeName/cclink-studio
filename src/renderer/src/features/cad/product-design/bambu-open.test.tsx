// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { BambuOpen } from './BambuOpen'

it('重新选择会复检，迟到的请求不能清空另一版，打开失败可重试或定位原文件', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const check = vi
    .fn()
    .mockResolvedValue({ state: 'ready' })
    .mockResolvedValueOnce({ state: 'missing', detail: '未安装' })
  const designStep = vi.fn()
  const revealPath = vi.fn(async () => {})
  const invalidate = vi.fn()
  const path = '/project/产品设计/零件/design.json'
  const render = (file: string, key: string) =>
    act(async () => {
      root.render(
        <BambuOpen
          key={key}
          root="/project"
          path={path}
          title="零件"
          file={file}
          version={file ? { file, revision: 'r', hash: 'h', detail: '备注' } : undefined}
          missing={false}
          invalidate={invalidate}
        />,
      )
    })
  const button = () => host.querySelector('button')!
  const original = window.cclinkStudio
  try {
    window.cclinkStudio = {
      runtimeComponents: { checkExternalTool: check },
      cad: { designStep },
      fs: { revealPath },
    } as never
    await render('', 'copy')
    expect(button().disabled).toBe(true)
    expect(check).not.toHaveBeenCalled()
    await render('V1.step', 'first')
    expect(button().disabled).toBe(true)
    expect(host.textContent).toContain('未安装')
    await render('V1.step', 'retry')
    expect(check).toHaveBeenCalledTimes(2)
    let finish!: (r: unknown) => void
    designStep.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await act(async () => button().click())
    expect(designStep).toHaveBeenCalledWith({
      kind: 'openBambu',
      path,
      version: { file: 'V1.step', hash: 'h', revision: 'r' },
    })
    await render('V2.step', 'second')
    await act(async () =>
      finish({
        success: true,
        data: { kind: 'openBambu', state: 'invalid', message: '旧文件丢失' },
      }),
    )
    expect(invalidate).not.toHaveBeenCalled()
    expect(host.textContent).not.toContain('V1.step')
    designStep.mockResolvedValueOnce({
      success: true,
      data: { kind: 'openBambu', state: 'failed', message: '系统拒绝' },
    })
    await act(async () => button().click())
    expect(button().disabled).toBe(false)
    expect(host.textContent).toContain('系统拒绝')
    await act(async () => host.querySelector<HTMLButtonElement>('aside button')!.click())
    expect(revealPath).toHaveBeenCalledWith({
      workspacePath: '/project',
      targetPath: '/project/产品设计/零件/V2.step',
    })
    designStep.mockResolvedValueOnce({
      success: true,
      data: { kind: 'openBambu', state: 'accepted', message: '系统已受理' },
    })
    await act(async () => button().click())
    expect(host.textContent).toContain('系统已受理')
    expect(host.textContent).not.toContain('系统拒绝')
  } finally {
    await act(async () => root.unmount())
    window.cclinkStudio = original
    vi.unstubAllGlobals()
  }
})
