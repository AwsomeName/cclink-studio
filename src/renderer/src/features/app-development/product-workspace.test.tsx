// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProductScan } from '@shared/app-development'
import { useFsStore } from '../../stores/fs-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { ProductDetail, useProductSession } from './product-workspace'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
let scans: Array<{ path: string; finish: (value: ProductScan) => void; fail: () => void }>

function App({ tab }: { tab: string }) {
  useProductSession(tab)
  return <ProductDetail />
}

const scan = (path: string, name: string): ProductScan => ({
  workspacePath: path,
  productRoot: 'product',
  activationGeneration: 1,
  scanSequence: 1,
  productId: path,
  status: 'ready',
  complete: true,
  issues: [],
  nodes: [
    {
      key: 'f',
      id: 'f',
      kind: 'feature',
      name,
      path: 'product/f',
      parentKey: null,
      featureId: 'f',
      roundId: null,
      issues: [],
      bindable: true,
      description: '',
      references: [],
    },
  ],
})

async function open(path: string, generation: number) {
  await act(async () => {
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path },
      generation,
    } as never)
    useFsStore.setState({ workspacePath: path })
    useTabStore.setState({
      tabs: [
        {
          id: path,
          type: 'app-development',
          title: 'App 开发',
          productSelection: JSON.stringify([path, 'feature', 'f', 'f']),
        },
      ],
      activeTabId: path,
    } as never)
    root.render(<App tab={path} />)
  })
  await act(async () => void (await vi.waitFor(() => expect(scans.at(-1)?.path).toBe(path))))
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  scans = []
  window.cclinkStudio = {
    fs: {
      watchDir: async () => () => {},
      cancelProductScan: async () => true,
      scanProduct: (path: string) =>
        new Promise((finish, reject) => scans.push({ path, finish, fail: () => reject(Error()) })),
    },
  } as never
  Element.prototype.scrollTo = (() => {}) as never
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('shows the last content at once when returning to a project, then the fresh scan', async () => {
  await open('/a', 1)
  expect(host.textContent).toContain('正在读取产品资料')
  await act(async () => scans.at(-1)!.finish(scan('/a', '功能甲')))
  expect(host.textContent).toContain('功能甲')

  await open('/b', 2)
  expect(host.textContent).not.toContain('功能甲')

  await open('/a', 3)
  expect(host.textContent).toContain('功能甲')
  expect(host.textContent).toContain('正在核对最新资料')
  await act(async () => scans.at(-1)!.finish(scan('/a', '功能乙')))
  expect(host.textContent).toContain('功能乙')
  expect(host.textContent).not.toContain('功能甲')
  expect(host.textContent).not.toContain('正在核对最新资料')
})

it('marks cached content as expired when the rescan fails', async () => {
  await open('/c', 4)
  await act(async () => scans.at(-1)!.finish(scan('/c', '功能丙')))
  await open('/d', 5)
  await open('/c', 6)
  await act(async () => scans.at(-1)!.fail())
  expect(host.textContent).toContain('功能丙')
  expect(host.textContent).toContain('已过期')
})
