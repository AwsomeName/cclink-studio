import * as React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cancelActivePanelResize } from '../../utils/panel-layout-drag-lifecycle'
import { OwnerBoardBottom } from './owner-board-bottom'

const { preview, save } = vi.hoisted(() => ({ preview: vi.fn(), save: vi.fn() }))
// Exercise the component's pointer handlers without a browser. Electron covers native capture.
vi.mock('react', async (actual) => ({
  ...(await actual<typeof React>()),
  useId: () => 'panel',
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useLayoutEffect: () => {},
  useState: (value: unknown) => [value, preview],
}))
vi.mock('../../stores/ui-store', async (actual) => ({
  ...(await actual<typeof import('../../stores/ui-store')>()),
  useUIStore: (select: (s: unknown) => unknown) =>
    select({ ownerBoardBottomHeight: 180, setOwnerBoardBottomHeight: save }),
}))

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.clearAllMocks()
})
afterEach(() => {
  cancelActivePanelResize()
  vi.unstubAllGlobals()
})
it.each(['release', 'pointercancel', 'layout switch'])(
  'drops the preview and ignores late events after %s',
  (finish) => {
    const sash = OwnerBoardBottom({ children: null }).props.children[0] as React.ReactElement<
      React.HTMLAttributes<HTMLDivElement>
    >
    const target = {
      focus: vi.fn(),
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
    }
    const event = (y: number) =>
      ({
        pointerId: 1,
        button: 0,
        isPrimary: true,
        clientY: y,
        preventDefault: vi.fn(),
        currentTarget: target,
      }) as unknown as React.PointerEvent<HTMLDivElement>
    sash.props.onPointerDown!(event(100))
    sash.props.onPointerMove!(event(80))
    expect(preview).toHaveBeenLastCalledWith(200)
    if (finish === 'release') sash.props.onPointerUp!(event(70))
    else if (finish === 'pointercancel') sash.props.onPointerCancel!(event(80))
    else cancelActivePanelResize()
    expect(preview).toHaveBeenLastCalledWith(null)
    expect(target.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(1)
    sash.props.onPointerMove!(event(60))
    sash.props.onPointerUp!(event(60))
    expect(preview).toHaveBeenLastCalledWith(null)
    if (finish === 'release') expect(save).toHaveBeenCalledExactlyOnceWith(210)
    else expect(save).not.toHaveBeenCalled()
  },
)
