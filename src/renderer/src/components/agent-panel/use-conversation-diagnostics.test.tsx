// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from '../../utils/clipboard'
import { collectUnifiedDiagnosticReport } from '../../features/diagnostics/unified-diagnostic-report'
import { useConversationDiagnostics } from './use-conversation-diagnostics'

vi.mock('../../utils/clipboard', () => ({ copyTextToClipboard: vi.fn() }))
vi.mock('../../features/diagnostics/unified-diagnostic-report', () => ({
  collectUnifiedDiagnosticReport: vi.fn(async ({ agentReport }) => 'report:' + agentReport),
}))
vi.mock('../common/Toast', () => ({ useToastStore: { getState: () => ({ show: vi.fn() }) } }))

let root: ReturnType<typeof createRoot>
let action: ReturnType<typeof useConversationDiagnostics>
function Probe({
  id,
  collect,
}: {
  id: string
  collect: Parameters<typeof useConversationDiagnostics>[1]
}) {
  action = useConversationDiagnostics(id, collect)
  return null
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await React.act(async () => root.unmount())
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
it('locks repeated requests and drops a late report after switching conversations', async () => {
  let finish!: (text: string) => void
  vi.mocked(collectUnifiedDiagnosticReport).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const collect = vi.fn(() => ({ agentReport: 'first' }))
  await React.act(async () => root.render(<Probe id="a" collect={collect} />))
  await React.act(async () => {
    action.onInvoke()
    action.onInvoke()
  })
  expect(collect).toHaveBeenCalledTimes(1)
  expect(action.state).toBe('disabled')
  await React.act(async () =>
    root.render(<Probe id="b" collect={() => ({ agentReport: 'second' })} />),
  )
  expect(action.state).toBe('enabled')
  await React.act(async () => {
    await action.onInvoke()
  })
  await React.act(async () => finish('stale'))
  expect(copyTextToClipboard).toHaveBeenCalledTimes(1)
  expect(copyTextToClipboard).toHaveBeenCalledWith('report:second')
})
it('disables unavailable reports and releases the action when collection fails', async () => {
  await React.act(async () => root.render(<Probe id="a" collect={undefined} />))
  expect(action.state).toBe('disabled')
  await React.act(async () =>
    root.render(
      <Probe
        id="b"
        collect={async () => {
          throw new Error('offline')
        }}
      />,
    ),
  )
  await React.act(async () => {
    await action.onInvoke()
  })
  expect(action.state).toBe('enabled')
  expect(copyTextToClipboard).not.toHaveBeenCalled()
})
