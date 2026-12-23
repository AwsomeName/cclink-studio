// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ExternalToolStatus } from '@shared/external-tools'
import { useToastStore } from '../common/Toast'
import { ExternalToolCard } from './ExternalToolCard'

it('copies only a current project command and preserves catalog guidance for other tools', async () => {
  const view = document.createElement('div')
  const root = createRoot(view)
  const writeText = vi.fn()
  const checkExternalTool = vi.fn()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  vi.stubGlobal('cclinkStudio', { runtimeComponents: { checkExternalTool } })
  const status: ExternalToolStatus = {
    id: 'wrangler',
    state: 'missing',
    path: null,
    version: null,
    detail: null,
    checkedAt: 1,
    installCommand: 'pnpm add -D wrangler',
  }
  const copy = () =>
    Array.from(view.querySelectorAll('button')).find((b) => b.textContent === '复制安装命令')
  const render = async (value: ExternalToolStatus) =>
    act(async () => {
      root.render(<ExternalToolCard toolId={value.id} status={value} />)
    })
  try {
    await render(status)
    expect(copy()?.title).toBe(status.installCommand)
    const updated = {
      ...status,
      state: 'ready' as const,
      installCommand: 'pnpm install --frozen-lockfile',
    }
    checkExternalTool.mockResolvedValue(updated)
    await act(async () => copy()!.click())
    expect(writeText).not.toHaveBeenCalled()
    await render(updated)
    await act(async () => copy()!.click())
    expect(writeText).toHaveBeenCalledWith(updated.installCommand)
    await render({ ...status, installCommand: undefined })
    expect(copy()).toBeUndefined()
    await render({ ...status, id: 'codex', installCommand: undefined })
    await act(async () => copy()!.click())
    expect(writeText).toHaveBeenLastCalledWith('npm install -g @openai/codex')
    expect(checkExternalTool).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => root.unmount())
    useToastStore.getState().dismiss()
    vi.unstubAllGlobals()
  }
})
