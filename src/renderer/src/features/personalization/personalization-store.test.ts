import { afterEach, expect, it, vi } from 'vitest'
import type { DesktopAliasState, WorkbenchAppearance } from '@shared/ipc/personalization'
import { usePersonalizationStore as store } from './personalization-store'

const reset = { defaultName: 'Studio', name: '', iconDataUrl: null, resetRevision: 1 }
const previous = { ...reset, name: '开物', iconDataUrl: 'data:old', resetRevision: 0 }
const currentAlias = { supported: true, status: 'synced', fileName: 'Studio' } as const
const previousAlias = { ...currentAlias, fileName: '开物' }

afterEach(() => {
  vi.unstubAllGlobals()
  store.setState({ appearance: null, alias: null })
})

it('ignores pre-reset IPC replies arriving after the default appearance and alias', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const getAppearance = vi
    .fn(async (): Promise<WorkbenchAppearance> => reset)
    .mockImplementationOnce(async () => {
      await gate
      return previous
    })
  const getDesktopAlias = vi
    .fn(async (): Promise<DesktopAliasState> => currentAlias)
    .mockImplementationOnce(async () => {
      await gate
      return previousAlias
    })
  const save = async () => {
    await gate
    return { success: true, appearance: previous, alias: previousAlias }
  }
  vi.stubGlobal('window', {
    cclinkStudio: { personalization: { getAppearance, getDesktopAlias, save } },
  })
  store.setState({ appearance: previous, alias: previousAlias })
  const api = store.getState()
  const pending = [api.load(), api.loadAlias(), api.save({ name: '开物', icon: { kind: 'keep' } })]
  await api.load()
  expect(store.getState().alias).toBeNull()
  await api.loadAlias()
  release()
  await Promise.all(pending)
  expect(store.getState()).toMatchObject({ appearance: reset, alias: currentAlias })
})
