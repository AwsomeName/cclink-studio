import { watch } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { capabilityId, type DataRule } from '../../shared/custom-capability/capability-schema'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import type { FileService } from '../fs/file-service'
import type { ProjectRef } from './capability-local-store'
import { CapabilityDataAccess } from './capability-data-access'
import {
  definitionParent,
  definitionPath,
  fence,
  missing,
  readDefinitionBytes,
  recoverDefinition,
  replaceDefinition,
  type DefinitionFiles,
} from './capability-definition'
import type { CapabilityWorkspaceSource } from './capability-source'

export class LocalCapabilitySource implements CapabilityWorkspaceSource {
  readonly project
  constructor(
    project: ProjectRef,
    private files: FileService,
    private journal: string,
  ) {
    this.project = project
  }
  async access() {
    this.project.assertCurrent()
    return {
      online: true,
      canReadBinary: true,
      canWriteData: true,
      canWriteDefinition: true,
      canUseAgent: true,
    }
  }
  recover() {
    return recoverDefinition(this.project.root, this.journal)
  }
  async listIds(signal: AbortSignal) {
    signal.throwIfAborted()
    const parent = definitionParent(this.project.root)
    await fence(parent)
    const entries = await readdir(parent, { withFileTypes: true }).catch((error) => {
      if (!missing(error)) throw error
      return []
    })
    signal.throwIfAborted()
    return entries
      .filter((item) => capabilityId.safeParse(item.name).success)
      .map((item) => item.name)
      .sort()
  }
  async readDefinition(id: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const bytes = await readDefinitionBytes(definitionPath(this.project.root, id))
    signal.throwIfAborted()
    this.project.assertCurrent()
    return bytes
  }
  data(rules: DataRule[], current: () => void, signal: AbortSignal) {
    return new CapabilityDataAccess(this.project, rules, this.files, () => {
      signal.throwIfAborted()
      current()
    })
  }
  replaceDefinition(id: string, files: DefinitionFiles, hash: string | null) {
    const { root, assertCurrent } = this.project
    return replaceDefinition(root, id, files, hash, assertCurrent, this.journal)
  }
  async removeDefinition(id: string, hash: string) {
    const { root, assertCurrent } = this.project
    const targetPath = definitionPath(root, id)
    if ((await readDefinitionBytes(targetPath)).hash !== hash) throw new CapabilityError('conflict')
    await this.files.withAccess(
      { trustedWorkspace: { kind: 'local', rootPath: root }, assertCurrent },
      () => this.files.trashPath({ workspacePath: root, targetPath }),
    )
  }
  subscribe(id: string, listener: () => void) {
    const watcher = watch(
      definitionPath(this.project.root, id),
      { recursive: true, persistent: false },
      listener,
    )
    watcher.on('error', () => {
      watcher.close()
      listener()
    })
    return () => watcher.close()
  }
}
