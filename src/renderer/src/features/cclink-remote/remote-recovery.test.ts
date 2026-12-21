import { describe, expect, it, vi, afterEach } from 'vitest'
import { useCclinkStore } from '../../stores/cclink-store'
import { watchCclinkHosts, watchOpenRemoteProjects } from './remote-recovery'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { remoteWorkspaceRef } from '@shared/workspace-ref'

afterEach(() => {
  vi.useRealTimers()
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
})
describe('remote host observation', () => {
  it('does not register a device, shares the timer and stops after the last project closes', async () => {
    vi.useFakeTimers()
    const refreshServers = vi.fn(async () => [])
    const connectRealtime = vi.fn(async () => true)
    const session = { loggedIn: true, user: null, accountOnly: true }
    useCclinkStore.setState({
      session,
      realtime: { state: 'online' },
      refreshServers,
      connectRealtime,
    })
    const stop = watchOpenRemoteProjects()
    const close = watchCclinkHosts()
    try {
      await vi.advanceTimersByTimeAsync(15000)
      expect(refreshServers).not.toHaveBeenCalled()
      useCclinkStore.setState({ session: { ...session, accountOnly: false } })
      useOpenProjectsStore.setState({
        openRemoteWorkspaceRefs: [
          remoteWorkspaceRef({ endpointId: 'agent', workspaceId: 'w', path: '/demo' }),
        ],
      })
      await vi.advanceTimersByTimeAsync(15000)
      expect(refreshServers).toHaveBeenCalledTimes(1)
      close()
      await vi.advanceTimersByTimeAsync(15000)
      expect(refreshServers).toHaveBeenCalledTimes(2)
      useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [] })
      await vi.advanceTimersByTimeAsync(30000)
      expect(refreshServers).toHaveBeenCalledTimes(2)
      expect(connectRealtime).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  })
})
