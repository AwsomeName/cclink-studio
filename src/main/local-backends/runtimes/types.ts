import type { BackendDetection } from '../../../shared/local-backends'
export interface LocalRuntimeAdapter {
  runtime: 'node'
  detect(root: string, options?: { manifestsOnly?: boolean }): Promise<BackendDetection[]>
}
