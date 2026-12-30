// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ignoreCompanyData } from '@shared/company-workspace/company-git'
import { CompanySpaceDialog } from './CompanySpaceDialog'
import { useFixedSpacesStore } from './fixed-spaces-state'
import { beginWorkspaceRuntimeTransition } from '../../utils/workspace-transition'
vi.mock('./fixed-spaces-store', async () => ({
  ...(await import('./fixed-spaces-state')),
  openBoundCompany: async () => false,
}))

let root: ReturnType<typeof createRoot>
const workspacePath = '/company'
const connectCompanySpace = vi.fn()
const inspectCompanyGit = vi.fn()
const status = { managed: false, ignored: ignoreCompanyData, tracked: false }
const show = () => act(async () => root.render(<CompanySpaceDialog />))
const toggle = () => document.querySelector<HTMLInputElement>('[role=switch]')!
const save = () =>
  act(async () => document.querySelector<HTMLButtonElement>('button.primary')!.click())

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.createElement('div'))
  connectCompanySpace.mockReset().mockResolvedValue({})
  inspectCompanyGit.mockReset().mockResolvedValue(status)
  vi.stubGlobal('cclinkStudio', {
    workspaceState: {
      connectCompanySpace,
      inspectCompanyGit,
      listCompanySpaces: async () => [{ workspacePath, state: 'company' }],
    },
  })
  useFixedSpacesStore.setState({
    setup: { section: 'overview', generation: beginWorkspaceRuntimeTransition() },
  })
})
afterEach(() => {
  act(() => root.unmount())
  useFixedSpacesStore.setState({ setup: null, spaces: null })
  vi.unstubAllGlobals()
})
it.each([true, false])(
  'R1 defaults isolation according to project sync (enabled=%s)',
  async (projectSyncEnabled) => {
    inspectCompanyGit.mockResolvedValue({ ...status, projectSyncEnabled })
    await show()
    expect(toggle().checked).toBe(!projectSyncEnabled)
    if (projectSyncEnabled)
      expect(document.body.textContent).toContain('开启后新增共享记录将不再随 Git 同步')
    await save()
    expect(connectCompanySpace).toHaveBeenCalledWith(
      projectSyncEnabled ? { workspacePath } : { workspacePath, gitPolicy: ignoreCompanyData },
    )
  },
)
it('R1 applies isolation to a synced project only on explicit opt-in', async () => {
  inspectCompanyGit.mockResolvedValue({ ...status, projectSyncEnabled: true })
  await show()
  await act(async () => toggle().click())
  await save()
  expect(connectCompanySpace).toHaveBeenCalledWith({ workspacePath, gitPolicy: ignoreCompanyData })
})
it('R1 skips Git writes when Git is unavailable', async () => {
  inspectCompanyGit.mockResolvedValue(null)
  await show()
  expect(document.body.textContent).toContain('不适用')
  await save()
  expect(connectCompanySpace).toHaveBeenCalledWith({ workspacePath })
})
it('R1 derives the switch and directory choices from the same reloaded rules', async () => {
  inspectCompanyGit.mockResolvedValue({ ...status, managed: true })
  await show()
  expect(toggle().checked).toBe(true)
  const ignored = { ...ignoreCompanyData, operations: false }
  inspectCompanyGit.mockResolvedValue({ ...status, managed: true, ignored })
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(toggle().checked).toBe(false)
  expect(
    Array.from(
      document.querySelectorAll<HTMLInputElement>('fieldset div input'),
      (el) => el.checked,
    ),
  ).toEqual([true, true, false])
  await save()
  expect(connectCompanySpace).toHaveBeenCalledWith({ workspacePath, gitPolicy: ignored })
})
it('R1 keeps a partial binding visible and retries the chosen isolation', async () => {
  connectCompanySpace.mockResolvedValueOnce({
    company: { workspacePath, projectId: 'id' },
    gitError: '已绑定，隔离未生效',
  })
  await show()
  await save()
  expect(document.body.textContent).toContain('已绑定，隔离未生效')
  expect(useFixedSpacesStore.getState().spaces?.company?.workspacePath).toBe(workspacePath)
  await save()
  expect(connectCompanySpace).toHaveBeenCalledTimes(2)
  expect(connectCompanySpace).toHaveBeenLastCalledWith({
    workspacePath,
    gitPolicy: ignoreCompanyData,
  })
})

it('R1 leaves sync untouched after an opt-in is withdrawn', async () => {
  inspectCompanyGit.mockResolvedValue({ ...status, projectSyncEnabled: true })
  await show()
  await act(async () => toggle().click())
  await act(async () => toggle().click())
  await save()
  expect(connectCompanySpace).toHaveBeenCalledWith({ workspacePath })
})

it('R2 keeps all managed directories ignored when expanding choices and saving unchanged', async () => {
  inspectCompanyGit.mockResolvedValue({ ...status, managed: true })
  await show()
  await act(async () => toggle().click())
  expect(toggle().checked).toBe(false)
  expect
    .soft(
      Array.from(
        document.querySelectorAll<HTMLInputElement>('fieldset div input'),
        (el) => el.checked,
      ),
    )
    .toEqual([true, true, true])
  await save()
  expect(connectCompanySpace).toHaveBeenCalledWith({ workspacePath, gitPolicy: ignoreCompanyData })
})
