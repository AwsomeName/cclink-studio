import { expect, it } from 'vitest'
import { backendPlatforms } from '../../shared/backend-hosting'
import { bindingSchema, cloudWorkspaceInput } from '../../shared/ipc/cloud-services'
import { hostingProvider } from './backend-hosting-provider'
it('only provides the implemented cloud platform and preserves strict v1 bindings', () => {
  expect(hostingProvider('cloudflare').descriptor).toEqual(backendPlatforms.cloudflare)
  expect(backendPlatforms['google-cloud-run']).toMatchObject({
    availability: 'planned',
    actions: [],
  })
  for (const platform of ['google-cloud-run', 'local-service'] as const)
    expect(() => hostingProvider(platform)).toThrow()
  const binding = {
    account: 'a'.repeat(32),
    id: '12345678-1234-4321-8123-123456789abc',
    alias: 'demo',
    key: 'demo',
    name: 'demo',
    environment: 'staging',
    kind: 'Worker',
  }
  expect(bindingSchema.parse(binding)).toEqual(binding)
  expect(bindingSchema.safeParse({ ...binding, platform: 'cloudflare' }).success).toBe(false)
  for (const action of ['discover', 'bind', 'deploy'])
    expect(cloudWorkspaceInput.safeParse({ action, platform: 'google-cloud-run' }).success).toBe(
      false,
    )
})
