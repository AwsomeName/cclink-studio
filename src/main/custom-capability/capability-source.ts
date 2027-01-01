import type { DataRule } from '../../shared/custom-capability/capability-schema'
import type { CapabilityDataAccess } from './capability-data-access'
import type { DefinitionBytes, DefinitionFiles, Definition } from './capability-definition'

import type { ProjectIdentity as CapabilityProject } from '../fs/project-file-source'
export type { CapabilityProject }
export interface CapabilitySourceAccess {
  online: boolean
  canReadBinary: boolean
  canWriteData: boolean
  canWriteDefinition: boolean
  canUseAgent: boolean
  reason?: string
}
export type { ProjectFileOptions as RemoteCapabilityOptions } from '../fs/project-files'
export interface CapabilityWorkspaceSource {
  readonly project: CapabilityProject
  access(signal: AbortSignal): Promise<CapabilitySourceAccess>
  listIds(signal: AbortSignal): Promise<string[]>
  readManifest?(id: string, signal: AbortSignal): Promise<Buffer>
  readDefinition(id: string, signal: AbortSignal): Promise<DefinitionBytes>
  data(
    rules: DataRule[],
    current: () => void,
    signal: AbortSignal,
  ): Pick<CapabilityDataAccess, 'allows' | 'read' | 'write' | 'list' | 'watch'>
  recover?(): Promise<void>
  replaceDefinition?(id: string, files: DefinitionFiles, hash: string | null): Promise<Definition>
  removeDefinition?(id: string, hash: string): Promise<void>
  subscribe(id: string, listener: (offline?: boolean) => void): () => void
}
