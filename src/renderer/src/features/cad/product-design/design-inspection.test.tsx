// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { modelUnsupported, remoteViewOnly } from '@shared/project-view'
import type { DesignRequest } from '@shared/ipc/cad'
import type { FsWatchDirEvent } from '@shared/ipc/fs'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useTabStore } from '../../../stores/tab-store'
import { useCclinkStore } from '../../../stores/cclink-store'
import { DesignLibrary, DesignView } from './DesignView'

vi.mock('./PartEdit', () => ({
  PartViewer: ({ onPick }: { onPick: (p: object) => void }) => (
    <button onClick={() => onPick({ x: 2, y: 3, z: 4 })}>点选模型</button>
  ),
}))
const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
const ref = remoteWorkspaceRef({ workspaceId: 'p', endpointId: 'dev', path: '/p' })
const dir = '/p/产品设计/零件'
const tab = {
  type: 'product-design' as const,
  id: 'd',
  filePath: dir,
  title: '零件',
  icon: '◇',
  workspaceRef: ref,
}
const manifest = {
  title: '整机',
  notes: ['设计说明'],
  trials: [],
  versions: [{ file: 'V1.step', detail: '历史尺寸' }],
}
const result = {
  kind: 'readDesign',
  hash: 'manifest',
  document: manifest,
  canReadBinary: false,
  modelError: modelUnsupported,
}
let emit: (event: FsWatchDirEvent) => void
let invoke: ReturnType<typeof vi.fn>
const buttons = () => Array.from(host.querySelectorAll('button'))
const button = (name: string) => buttons().find((b) => b.textContent?.includes(name))!
const advance = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(150)
  })
const initial = useCclinkStore.getState().session
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  invoke = vi.fn(async (input: DesignRequest) => {
    if (!('ref' in input)) throw Error('unexpected local API')
    return {
      success: true,
      data:
        input.action.kind === 'listDesigns'
          ? {
              kind: 'listDesigns',
              items: [{ path: '产品设计/零件', title: '零件' }],
              files: [{ path: '产品设计/说明.md', type: 'text' }],
              canReadBinary: false,
            }
          : result,
    }
  })
  window.cclinkStudio = {
    fs: {
      watchDir: async (_: unknown, send: typeof emit) => {
        emit = send
        return () => {}
      },
    },
    cad: { designStep: invoke },
  } as never
  useWorkspaceStore.setState({ activeWorkspaceRef: ref, generation: 2 })
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  useCclinkStore.setState({ session: initial })
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('keeps CCLink text, versions and trial history accessible, clearing content on account change', async () => {
  await act(async () =>
    root.render(
      <>
        <DesignLibrary project={ref} />
        <DesignView dir={dir} project={ref} tab={tab} />
      </>,
    ),
  )
  await advance()
  expect(host.textContent).toContain(modelUnsupported)
  expect(host.textContent).toContain(remoteViewOnly)
  expect(host.textContent).toContain('设计说明')
  expect(button('说明.md')).toBeDefined()
  expect(button('新建或导入设计').disabled).toBe(true)
  expect(button('V1.step').disabled).toBe(false)
  expect(button('核验几何')).toBeUndefined()
  expect(button('在 Bambu Studio 中打开')).toBeUndefined()
  expect(button('告诉 Agent')).toBeUndefined()
  expect(invoke.mock.calls.map(([request]) => request.action.kind).sort()).toEqual([
    'listDesigns',
    'readDesign',
  ])
  await act(async () => {
    useCclinkStore.setState({ session: { ...initial, user: { id: 'other' } } } as never)
  })
  expect(host.textContent).not.toContain('设计说明')
})
it('measures the displayed STEP, keeps the last complete view after failure, cancels late reads on disconnect', async () => {
  const project = { ...ref, transport: 'codexhost' as const }
  useWorkspaceStore.setState({ activeWorkspaceRef: project })
  const model = {
    ...result,
    canReadBinary: true,
    modelError: undefined,
    geometry: {
      hash: 'step',
      path: '产品设计/零件/model.step',
      target: { stl: 'YQ==', size: [1, 2, 3] },
      instances: [],
    },
  }
  invoke.mockResolvedValueOnce({ success: true, data: model })
  await act(async () =>
    root.render(<DesignView dir={dir} project={project} tab={{ ...tab, workspaceRef: project }} />),
  )
  await advance()
  await act(async () => button('点选模型').click())
  invoke.mockResolvedValueOnce({
    success: true,
    data: { kind: 'measure', input: 'step', sections: [[1, 3]] },
  })
  await act(async () => button('测量实体区间').click())
  expect(invoke.mock.calls.at(-1)?.[0]).toMatchObject({
    ref: project,
    generation: 2,
    action: { kind: 'measure', path: dir + '/model.step', expectedHash: 'step', point: [2, 3, 4] },
  })
  expect(host.textContent).toContain('厚 2.00 mm')
  invoke.mockResolvedValueOnce({
    success: true,
    data: { ...result, canReadBinary: true, modelError: '装配读取失败' },
  })
  await act(async () => button('刷新').click())
  await advance()
  expect(host.textContent).toContain('上次完整结果已过期')
  expect(button('点选模型')).toBeDefined()
  expect(button('测量实体区间').disabled).toBe(true)
  let finish!: (data: unknown) => void
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await act(async () => button('刷新').click())
  await advance()
  const id = invoke.mock.calls.at(-1)?.[0].id
  await act(async () =>
    emit({ watchId: 'x', event: 'change', offline: true, filePath: project.path }),
  )
  expect(invoke.mock.calls.at(-1)?.[0]).toMatchObject({ id, action: { kind: 'cancel' } })
  await act(async () =>
    finish({ success: true, data: { ...model, document: { ...manifest, title: '迟到' } } }),
  )
  expect(host.textContent).not.toContain('迟到')
  expect(host.textContent).toContain('离线')
})
