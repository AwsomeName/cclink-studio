import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '../../../shared/workspace-ref'
import { buildAgentResourceContext } from '../../agent/resource-context'
import { DEFAULT_SETTINGS } from '../../settings/types'
import { backendWorkspacePath } from './workspace-path'

it.each(['cclink', 'codexhost'] as const)(
  'never falls back to a local path for a %s resource context',
  async (transport) => {
    const ref = remoteWorkspaceRef(
      { endpointId: 'host', workspaceId: 'biology', path: '/remote' },
      transport,
    )
    const resourceContext = await buildAgentResourceContext({
      context: { workspaceRef: ref },
      message: '',
      scope: { kind: 'all' },
      browserTabId: null,
      settings: DEFAULT_SETTINGS,
    })
    const legacy = vi.fn(() => '/active')
    expect(backendWorkspacePath({ resourceContext, workspacePath: '/stale' }, legacy)).toBe('')
    expect(legacy).not.toHaveBeenCalled()
    expect(backendWorkspacePath({ workspacePath: '/explicit' }, legacy)).toBe('/explicit')
    expect(backendWorkspacePath(undefined, legacy)).toBe('/active')
  },
)
