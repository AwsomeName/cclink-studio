// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const show = vi.hoisted(() => vi.fn())
vi.mock('../../components/common/Toast', () => ({
  useToastStore: { getState: () => ({ show }) },
}))
vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: { getState: () => ({ activeWorkspaceRef: { kind: 'local', path: '/a' } }) },
}))

import { closeSearch, updateSearch, useSearchStore } from './search-store'
import { usePerform } from './use-perform'

let root: Root
let current: ReturnType<typeof usePerform>
function Probe() {
  current = usePerform()
  return null
}
/** key 变化对应切换项目后重建浮层。 */
const render = (key: string) => act(() => root.render(createElement(Probe, { key })))
const isOpen = () => useSearchStore.getState().open

function start() {
  let resolve!: () => void
  let reject!: (cause: Error) => void
  const action = new Promise<void>((done, fail) => {
    resolve = done
    reject = fail
  })
  let finished!: Promise<void>
  act(() => {
    finished = current.perform(() => action)
  })
  const settle = (run: () => void) =>
    act(async () => {
      run()
      await finished
    })
  return {
    succeed: () => settle(resolve),
    fail: (text: string) => settle(() => reject(Error(text))),
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  show.mockReset()
  root = createRoot(document.createElement('div'))
  updateSearch({ open: true })
  render('a')
})
afterEach(() => {
  act(() => root.unmount())
  closeSearch()
  vi.unstubAllGlobals()
})

it('当前浮层内失败时保留浮层并就地显示错误', async () => {
  await start().fail('文件未打开')
  expect(current).toMatchObject({ busy: false, error: '文件未打开' })
  expect(isOpen()).toBe(true)
  expect(show).not.toHaveBeenCalled()
})

it('跨项目打开成功后关闭重建的浮层', async () => {
  const opening = start()
  render('b')
  await opening.succeed()
  expect(isOpen()).toBe(false)
})

it('跨项目打开失败时关闭空白浮层，并用全局提示显示原因', async () => {
  const opening = start()
  render('b')
  await opening.fail('文件未打开')
  expect(isOpen()).toBe(false)
  expect(show).toHaveBeenCalledExactlyOnceWith('文件未打开', 'error')
})

it.each(['succeed', 'fail'] as const)('旧操作 %s 时不关闭重新打开的浮层', async (outcome) => {
  const opening = start()
  act(() => closeSearch())
  render('closed')
  updateSearch({ open: true })
  if (outcome === 'succeed') await opening.succeed()
  else await opening.fail('来源项目已切换')
  expect(isOpen()).toBe(true)
})
