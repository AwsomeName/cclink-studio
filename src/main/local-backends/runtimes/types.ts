import type { BackendDetection } from '../../../shared/local-backends'
export interface LocalRuntimeAdapter {
  runtime: 'node'
  detect(root: string): Promise<BackendDetection[]>
}
