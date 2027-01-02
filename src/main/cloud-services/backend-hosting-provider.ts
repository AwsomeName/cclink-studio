import type { BackendPlatform, BackendPlatformDescriptor } from '../../shared/backend-hosting'
import type {
  CloudBinding,
  CloudChecks,
  CloudDraft,
  CloudMetrics,
  CloudResource,
  Deployment,
  HistoricalVersion,
  Observation,
  Pipeline,
} from '../../shared/ipc/cloud-services'
import { cloudflareProvider } from './cloudflare-provider'

export interface InspectionResult {
  observation: Observation
  versions: HistoricalVersion[]
  receipt?: 'current' | 'superseded'
}
export interface BackendHostingProvider {
  readonly descriptor: BackendPlatformDescriptor
  verify(
    account: string,
    token: string,
  ): Promise<{ access: string[]; warnings: string[]; checks?: CloudChecks }>
  discover(
    account: string,
    token: string,
  ): Promise<{ resources: CloudResource[]; warnings: string[] }>
  inspect(target: CloudDraft, token: string, operation?: Deployment): Promise<InspectionResult>
  observe(
    target: CloudBinding,
    token: string,
    action: 'usage' | 'logs',
    current: () => void,
  ): Promise<CloudMetrics>
  matchRelease(
    repository: string,
    token: string,
    target: CloudDraft,
  ): Promise<{ pipeline: Pipeline; sha: string; supportsRollback: boolean }>
  dispatch(
    token: string,
    pipeline: Pipeline,
    operation: Deployment,
    previous: string,
  ): Promise<number | undefined>
  follow(
    token: string,
    pipeline: Pipeline,
    operation: Deployment,
    inspection: InspectionResult,
  ): Promise<void>
}
const providers = new Map<BackendPlatform, BackendHostingProvider>([
  ['cloudflare', cloudflareProvider],
])
export function hostingProvider(platform: BackendPlatform) {
  const provider = providers.get(platform)
  if (!provider) throw Error('该平台未接入云端托管')
  return provider
}
