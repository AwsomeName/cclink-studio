import { app } from 'electron'
import { join } from 'node:path'
import type { CredentialService } from '../credentials/credential-service'
import type { RuntimeComponentManager } from '../runtime-components/runtime-component-manager'
import { PROXY_CORE_SUBSCRIPTION_CREDENTIAL_ID, ProxyCoreService } from './proxy-core-service'

const COMPONENT_ID = 'proxy-core-mihomo' as const

export function createProxyCoreService(
  components: RuntimeComponentManager | null,
  credentials: CredentialService | null,
): ProxyCoreService {
  return new ProxyCoreService({
    workDir: join(app.getPath('userData'), 'proxy-core'),
    isAvailable: () =>
      Boolean(components?.listRuntimeResources().some((item) => item.componentId === COMPONENT_ID)),
    installedVersion: async () =>
      (await components?.resolveRuntimeResource(COMPONENT_ID))?.version ?? null,
    acquire: async () => {
      const lease = await components?.acquireRuntimeResource(COMPONENT_ID)
      const executablePath = lease?.files['mihomo']
      if (!lease || !executablePath) {
        lease?.release()
        return null
      }
      return { version: lease.version, executablePath, release: () => lease.release() }
    },
    getSubscriptionUrl: () =>
      credentials?.resolveCredential(PROXY_CORE_SUBSCRIPTION_CREDENTIAL_ID)?.url ?? null,
    saveSubscriptionUrl: async (url) => {
      if (!credentials) throw new Error('本地凭证服务不可用')
      await credentials.setCredential({
        id: PROXY_CORE_SUBSCRIPTION_CREDENTIAL_ID,
        kind: 'generic',
        fields: { url },
      })
    },
    clearSubscriptionUrl: async () => {
      await credentials?.removeCredential(PROXY_CORE_SUBSCRIPTION_CREDENTIAL_ID)
    },
  })
}
