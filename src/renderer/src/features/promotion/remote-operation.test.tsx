// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import type { ProjectChangeApi } from '@shared/ipc/project-change'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { ProjectSessionPort, storageKey } from '../remote-session/project-session-port'
import { RemoteOperationStatus, runRemote } from './remote-operation'

const ref = remoteWorkspaceRef(
  { endpointId: 'host', workspaceId: 'project', path: '/repo' },
  'codexhost',
)
const initial = useWorkspaceStore.getState()
afterEach(() => {
  localStorage.clear()
  useWorkspaceStore.setState(initial, true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(['{', '{"proofs":[]}'])(
  'allows explicit dismissal of a rejected legacy receipt %s only while unchanged',
  async (raw) => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    const key = storageKey(ref, 'pending')
    const binding = storageKey(ref, '选题')
    localStorage.setItem(binding, 'existing-session')
    localStorage.setItem(key, raw)
    const change = vi.fn<ProjectChangeApi>(async ({ request }) => {
      if (request.op === 'migrate') throw Error('旧回执格式错误')
      return {}
    })
    vi.stubGlobal('cclinkStudio', { projectChange: change })
    const dispatch = vi.spyOn(ProjectSessionPort, 'dispatch')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const submit = () =>
      runRemote(
        ref,
        '选题',
        '更新',
        [{ path: '宣发/选题与排期.json', original: null, hash: 'a'.repeat(64) }],
        () => {},
      )
    const el = document.createElement('div')
    const root = createRoot(el)
    const click = async (label: string) => {
      const button = [...el.querySelectorAll('button')].find((b) => b.textContent === label)
      expect(button, label).toBeDefined()
      await act(async () => button!.click())
    }
    try {
      await act(async () => root.render(<RemoteOperationStatus workspace={ref} />))
      expect(localStorage.getItem(key)).toBe(raw)
      expect(confirm).not.toHaveBeenCalled()
      await click('结束核对')
      expect(confirm).toHaveBeenCalledOnce()
      expect(localStorage.getItem(key)).toBe(raw)
      await act(async () => {
        await expect(submit()).rejects.toThrow('旧回执格式错误')
      })
      if (raw === '{') {
        confirm.mockImplementationOnce(() => {
          localStorage.setItem(key, 'replacement')
          return true
        })
        await click('结束核对')
        expect(localStorage.getItem(key)).toBe('replacement')
        expect(el.textContent).toContain('已变化')
        await click('重新核验')
      }
      confirm.mockReturnValue(true)
      await click('结束核对')
      expect(localStorage.getItem(key)).toBeNull()
      expect(localStorage.getItem(binding)).toBe('existing-session')
      expect(el.textContent).not.toContain('结束核对')
      expect(
        change.mock.calls.every(
          ([input]) => input.request.op === 'migrate' || input.request.op === 'pending',
        ),
      ).toBe(true)
      expect(dispatch).not.toHaveBeenCalled()
      // Only a new explicit action can reach preparation again.
      change.mockRejectedValueOnce(Error('stop before sending'))
      await act(async () => {
        await expect(submit()).rejects.toThrow('stop before sending')
      })
      expect(change.mock.calls.at(-1)?.[0].request.op).toBe('prepare')
    } finally {
      await act(async () => root.unmount())
    }
  },
)
