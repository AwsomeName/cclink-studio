import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { CodexHostTerminalInfo } from './CodexHostTerminalInfo'

const ref = remoteWorkspaceRef(
  {
    endpointId: '11111111-1111-4111-8111-111111111111',
    workspaceId: 'ws-1',
    path: '/repo',
    endpointName: 'Dev Mac',
  },
  'codexhost',
)

it.each([
  ['writable', '可输入'],
  ['readonly', '只读'],
  ['reconnecting', '重连中'],
  ['exited', '已退出'],
  ['error', '异常结束'],
  [undefined, '连接中'],
] as const)('shows host, path and state for %s', (access, label) => {
  const html = renderToStaticMarkup(
    <CodexHostTerminalInfo workspaceRef={ref} path="/repo" access={access} />,
  )
  expect(html).toContain('CodexHost · Dev Mac')
  expect(html).toContain('color:var(--remote-host-violet)')
  expect(html).toContain('/repo')
  expect(html).toContain(`>${label}</span>`)
})

it('does not show a stale writable state when the original terminal is unverified', () => {
  const html = renderToStaticMarkup(
    <CodexHostTerminalInfo
      workspaceRef={ref}
      path="/repo"
      access="writable"
      verifyError="连接超时"
    />,
  )
  expect(html).toContain('待核对')
  expect(html).not.toContain('可输入')
})
