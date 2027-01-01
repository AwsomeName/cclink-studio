import type { DesignData } from './design-data'
export interface DesignDocument extends DesignData {
  properties: {
    title: string
    assembly?: DesignData['assembly']
    resources: { path: string; access: 'read' | 'write' }[]
  }
  records: { text: string }[]
}
