// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { OPEN_CODE_BINDING, type AgentRuntimeBinding } from '@shared/agent-runtime'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWindowsSetupNotice } from './windows-setup-notice'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.restoreAllMocks()
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
})

it('asks for a key on Windows and disappears once the user comes back with one', async () => {
  let status = { configured: false, model: undefined as string | undefined }
  const openCode = vi.fn(async () => status)
  Object.assign(window, { cclinkStudio: { runtimeComponents: { openCode } } })
  const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  let notices: ReturnType<typeof useWindowsSetupNotice> = []
  function Probe({ binding }: { binding: AgentRuntimeBinding }) {
    notices = useWindowsSetupNotice('agent-1', binding)
    return null
  }
  const root = createRoot(document.createElement('div'))
  const render = (binding: AgentRuntimeBinding) =>
    act(async () => root.render(<Probe binding={binding} />))
  await render(OPEN_CODE_BINDING)
  expect(notices).toHaveLength(1)
  await render({ kind: 'codex' })
  expect(notices).toEqual([])
  await render(OPEN_CODE_BINDING)
  await act(async () => useAppPageStore.setState({ page: 'settings' }))
  status = { configured: true, model: 'deepseek-flash' }
  await act(async () => useAppPageStore.setState({ page: 'workbench' }))
  expect(notices).toEqual([])
  platform.mockReturnValue('MacIntel')
  status = { configured: false, model: undefined }
  await render({ ...OPEN_CODE_BINDING })
  expect(notices).toEqual([])
  await act(async () => root.unmount())
})
