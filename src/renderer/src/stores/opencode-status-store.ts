import { create } from 'zustand'
import type { OpenCodeAction, OpenCodeStatus } from '@shared/opencode'

// New drafts are allocated synchronously, including before the composer mounts.
export const useOpenCodeStatusStore = create<{ status?: OpenCodeStatus; error: string }>(() => ({
  error: '',
}))

let sequence = 0
export async function runOpenCodeAction(input: OpenCodeAction) {
  const id = ++sequence
  try {
    const status = await window.cclinkStudio.runtimeComponents.openCode(input)
    if (id === sequence) useOpenCodeStatusStore.setState({ status, error: '' })
    return true
  } catch (e) {
    if (id === sequence)
      useOpenCodeStatusStore.setState({
        status: input.action === 'status' ? undefined : useOpenCodeStatusStore.getState().status,
        error: e instanceof Error ? e.message : '无法读取 OpenCode，请重启 Studio',
      })
    return false
  }
}
