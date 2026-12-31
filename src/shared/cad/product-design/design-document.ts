import type { AssemblyInstance } from './assembly'
import type { WorkTaskMode, WorkTaskStatus } from '../../task-modes'

// The design views and STEP operations only consume this projection of the backing document.
export interface DesignDocument {
  properties: {
    title: string
    mode: WorkTaskMode
    status: WorkTaskStatus
    assembly?: AssemblyInstance[]
    resources: { path: string; access: 'write' | 'read' }[]
  }
  records: { text: string }[]
}
