export type LocalService = 'managed' | 'registered' | 'checklist' | 'tasks'
export type HostingTarget =
  | { platform: 'cloudflare'; id?: string; add?: boolean }
  | {
      platform: 'local-service'
      product?: true
      service?: LocalService
      id?: string
      add?: boolean
    }
  | { platform: 'add' }
  | { platform: 'google-cloud-run' }

export type BackendPlatform = Exclude<HostingTarget['platform'], 'add'>
export type BackendPlatformDescriptor = {
  platform: BackendPlatform
  label: string
  availability: 'available' | 'planned'
  actions: readonly (
    | 'discover'
    | 'bind'
    | 'inspect'
    | 'logs'
    | 'usage'
    | 'versions'
    | 'deploy'
    | 'rollback'
    | 'start'
    | 'stop'
    | 'restart'
    | 'configure'
    | 'remove'
    | 'open'
  )[]
}
export const backendPlatforms = {
  cloudflare: {
    platform: 'cloudflare',
    label: 'Cloudflare',
    availability: 'available',
    actions: ['discover', 'bind', 'inspect', 'logs', 'usage', 'versions', 'deploy', 'rollback'],
  },
  'local-service': {
    platform: 'local-service',
    label: '本地服务',
    availability: 'available',
    actions: [
      'discover',
      'inspect',
      'logs',
      'start',
      'stop',
      'configure',
      'restart',
      'open',
      'remove',
    ],
  },
  'google-cloud-run': {
    platform: 'google-cloud-run',
    label: 'Google Cloud Run',
    availability: 'planned',
    actions: [],
  },
} as const satisfies Record<BackendPlatform, BackendPlatformDescriptor>

export function companyProductId(target?: { platform: string; product?: boolean; id?: string }) {
  return target?.platform === 'local-service' && target.product ? target.id : undefined
}
