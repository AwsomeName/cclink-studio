// @vitest-environment jsdom
import * as React from 'react'
import { act, useRef } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { version } from '../../../../../package.json'
import { APP_EDITION_LABEL } from '../../app-metadata'
import { StatusBarMore } from './StatusBarMore'
import { StatusBarVersion } from './StatusBarVersion'

const fixture = vi.hoisted(() => ({
  workspace: { kind: 'local', path: '/tmp/项目' },
  open: vi.fn(),
  showWorkbench: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('../../features/web-resources/open-default-browser-tab', () => ({
  openDefaultBrowserTab: fixture.open,
}))
vi.mock('../../stores/tab-store', () => ({ currentTabWorkspace: () => fixture.workspace }))
vi.mock('../../stores/app-page-store', () => ({
  useAppPageStore: { getState: () => ({ showWorkbench: fixture.showWorkbench }) },
}))
vi.mock('../common/Toast', () => ({
  useToastStore: { getState: () => ({ show: fixture.toast }) },
}))
vi.mock('../../features/context-actions/context-menu-store', () => ({
  useContextMenuStore: { getState: () => ({ open: false }) },
}))

const onContextMenu = vi.fn()
const onCopyVersion = vi.fn()
const contextProps = (itemId: string) => ({ 'data-status-item': itemId, onContextMenu })

function Bar() {
  const bar = useRef<HTMLDivElement>(null)
  return (
    <div className="status-bar" ref={bar}>
      <StatusBarMore bar={bar} contextProps={contextProps} onCopyVersion={onCopyVersion} />
      <StatusBarVersion contextProps={contextProps('edition')} />
    </div>
  )
}

let host: HTMLDivElement
let root: Root
const entry = () => host.querySelector<HTMLButtonElement>('.status-bar-edition')!
const panelButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('.status-more-panel button'))
const openMore = () => act(() => host.querySelector<HTMLButtonElement>('.status-more')!.click())

beforeEach(() => {
  vi.clearAllMocks()
  fixture.open.mockResolvedValue({ tabId: 'repository', saveable: true })
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<Bar />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('shows the full version and opens the repository in a workbench tab', async () => {
  expect(entry().textContent).toMatch(/^CCLink Studio (Dev )?v/)
  expect(entry().textContent!.endsWith(` v${version}`)).toBe(true)
  expect(entry().title).toContain('GitHub')
  expect(entry().title).toContain('右键复制')

  await act(async () => entry().click())
  expect(fixture.showWorkbench).toHaveBeenCalledOnce()
  expect(fixture.open).toHaveBeenCalledExactlyOnceWith(fixture.workspace, {
    initialUrl: 'https://github.com/AwsomeName/cclink-studio',
    title: 'CCLink Studio · GitHub',
  })
  expect(fixture.toast).not.toHaveBeenCalled()
})

it('reports failures but stays quiet when account selection is cancelled', async () => {
  fixture.open.mockResolvedValueOnce({ tabId: '', saveable: false })
  await act(async () => entry().click())
  expect(fixture.toast).not.toHaveBeenCalled()

  fixture.open.mockResolvedValueOnce({ tabId: '', saveable: false, error: '项目已切换' })
  await act(async () => entry().click())
  expect(fixture.toast).toHaveBeenLastCalledWith(expect.stringContaining('项目已切换'), 'error')

  fixture.open.mockRejectedValueOnce(new Error('创建失败'))
  await act(async () => entry().click())
  expect(fixture.toast).toHaveBeenLastCalledWith(expect.stringContaining('创建失败'), 'error')
})

it('forwards one folded entry from More and keeps the version copyable', async () => {
  entry().style.visibility = 'hidden'
  openMore()
  expect(panelButtons().map((button) => button.textContent)).toEqual([
    `${APP_EDITION_LABEL} GitHub ↗`,
    '复制版本信息',
  ])
  act(() => {
    panelButtons()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
  })
  expect(onContextMenu).toHaveBeenCalledOnce()

  await act(async () => panelButtons()[0].click())
  expect(fixture.open).toHaveBeenCalledOnce()
  expect(panelButtons()).toHaveLength(0)

  openMore()
  act(() => panelButtons()[1].click())
  expect(onCopyVersion).toHaveBeenCalledOnce()
  expect(fixture.open).toHaveBeenCalledOnce()
})

it('never removes the entry with CSS; it only shortens or folds into More', () => {
  const css = ['status-layout.css', 'recording-status.css', 'update-status.css']
    .map((file) =>
      readFileSync(join(process.cwd(), 'src/renderer/src/components/status-bar', file), 'utf8'),
    )
    .join('\n')
  const rules = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
  const selectorsWith = (declaration: string) =>
    rules.filter(([, , body]) => body.includes(declaration)).map(([, selector]) => selector)
  const wholeEntry = /\.status-bar-edition(?!-)/

  expect(selectorsWith('display: none').filter((s) => wholeEntry.test(s))).toEqual([])
  expect(selectorsWith('max-width').filter((s) => wholeEntry.test(s))).toEqual([])
  expect(selectorsWith('visibility: hidden').some((s) => wholeEntry.test(s))).toBe(true)
})
