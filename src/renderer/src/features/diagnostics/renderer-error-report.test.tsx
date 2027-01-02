// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ErrorBoundary } from '../../components/common/ErrorBoundary'
import { installStartupErrorReport } from './renderer-error-report'

const record = vi.fn()
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  record.mockReset().mockResolvedValue(undefined)
  Object.assign(window, { cclinkStudio: { diagnostics: { recordRendererError: record } } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'cclinkStudio')
})

function BrokenStrip(): never {
  throw new TypeError('bad state')
}

it('saves the error and component location, and still shows the fallback if saving fails', async () => {
  record.mockRejectedValue(new Error('offline'))
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () =>
    root.render(
      <ErrorBoundary area="整个窗口">
        <BrokenStrip />
      </ErrorBoundary>,
    ),
  )
  expect(host.textContent).toContain('bad state')
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'render',
      area: '整个窗口',
      message: 'TypeError: bad state',
      componentStack: expect.stringContaining('BrokenStrip'),
    }),
  )
  act(() => root.unmount())
})

it('reports script errors only while the window is still blank', () => {
  const host = document.createElement('div')
  installStartupErrorReport(host)
  window.dispatchEvent(new ErrorEvent('error', { error: new Error('early') }))
  host.append(document.createElement('main'))
  window.dispatchEvent(new ErrorEvent('error', { error: new Error('late') }))
  expect(record).toHaveBeenCalledOnce()
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'startup', message: 'Error: early' }),
  )
})
