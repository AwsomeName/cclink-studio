import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useClaudeComponentStatusStore } from './claude-component-status-store'

describe('useClaudeComponentStatusStore', () => {
  beforeEach(() => {
    useClaudeComponentStatusStore.setState({
      claudeRuntime: null,
      managedClaude: null,
      claudeSdk: null,
      runtimeFailed: false,
      sdkBusy: false,
      runtimeBusy: false,
      lastError: null,
      initialized: false,
    })
  })

  it('refreshes runtime and sdk statuses and installs sdk cleanly through single store', async () => {
    let sdkHealth: 'not-installed' | 'healthy' = 'not-installed'
    const installManagedClaudeSdk = vi.fn(async () => {
      sdkHealth = 'healthy'
      return {
        success: true,
        status: {
          componentId: 'claude-sdk' as const,
          constrainedVersion: '0.3.211',
          availableVersion: '0.3.211',
          health: 'healthy' as const,
          installedVersion: '0.3.211',
          phase: 'installed' as const,
          progress: null,
          failure: null,
        },
      }
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        settings: {
          getClaudeRuntimeStatus: vi.fn(async () => ({ success: true, status: null })),
        },
        runtimeComponents: {
          getManagedClaudeStatus: vi.fn(async () => ({
            componentId: 'claude-runtime',
            platform: 'darwin',
            arch: 'arm64',
            supported: true,
            constrainedVersion: '2.1.211',
            availableVersion: '2.1.211',
            updateAvailable: false,
            health: 'healthy',
            installedVersions: ['2.1.211'],
            phase: 'installed',
            progress: null,
            failure: null,
          })),
          getManagedClaudeSdkStatus: vi.fn(async () => ({
            componentId: 'claude-sdk',
            constrainedVersion: '0.3.211',
            availableVersion: '0.3.211',
            health: sdkHealth,
            installedVersion: sdkHealth === 'healthy' ? '0.3.211' : null,
            phase: sdkHealth === 'healthy' ? 'installed' : 'idle',
            progress: null,
            failure: null,
          })),
          installManagedClaudeSdk,
        },
      },
    })

    await useClaudeComponentStatusStore.getState().refresh()
    expect(useClaudeComponentStatusStore.getState().claudeSdk?.health).toBe('not-installed')
    expect(useClaudeComponentStatusStore.getState().managedClaude?.health).toBe('healthy')

    const result = await useClaudeComponentStatusStore.getState().installSdk()
    expect(result?.success).toBe(true)
    expect(installManagedClaudeSdk).toHaveBeenCalledOnce()
    expect(useClaudeComponentStatusStore.getState().claudeSdk?.health).toBe('healthy')
    expect(useClaudeComponentStatusStore.getState().sdkBusy).toBe(false)

    // Stale error clears once a healthy refresh arrives.
    useClaudeComponentStatusStore.setState({ lastError: 'stale network error' })
    await useClaudeComponentStatusStore.getState().refresh()
    expect(useClaudeComponentStatusStore.getState().lastError).toBeNull()
    vi.unstubAllGlobals()
  })
})
