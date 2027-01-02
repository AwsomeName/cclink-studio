import { LocalProjectFiles } from '../fs/local-project-files'
import { capabilityId, type DataRule } from '../../shared/custom-capability/capability-schema'
import { CapabilityError } from '../../shared/custom-capability/capability-bridge'
import type { FileService } from '../fs/file-service'
import type { ProjectRef } from './capability-local-store'
import { CapabilityDataAccess } from './capability-data-access'
import {
  definitionPath,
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
    private source = new LocalProjectFiles(project, files),
  ) {
    this.project = project
  }
  async access(signal: AbortSignal) {
    const access = await this.source.access(signal)
    return { ...access, canWriteData: access.canWrite, canWriteDefinition: access.canWrite }
  }
  recover() {
    return recoverDefinition(this.project.root, this.journal)
  }
  async listIds(signal: AbortSignal) {
    signal.throwIfAborted()
    const entries = await this.source.list('.cclink-studio/capabilities', signal).catch((error) => {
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
    const bytes = await readDefinitionBytes(
      definitionPath(this.project.root, id),
      this.source,
      '.cclink-studio/capabilities/' + id,
      signal,
    )
    signal.throwIfAborted()
    this.project.assertCurrent()
    return bytes
  }
  data(rules: DataRule[], current: () => void, signal: AbortSignal) {
    return new CapabilityDataAccess(
      this.project,
      rules,
      this.files,
      () => {
        signal.throwIfAborted()
        current()
      },
      this.source,
      signal,
    )
  }
  replaceDefinition(id: string, files: DefinitionFiles, hash: string | null) {
    const { root, assertCurrent } = this.project
    return replaceDefinition(root, id, files, hash, assertCurrent, this.journal)
  }
  async removeDefinition(id: string, hash: string) {
    const { root, assertCurrent } = this.project
    const targetPath = definitionPath(root, id)
    if ((await this.readDefinition(id, new AbortController().signal)).hash !== hash)
      throw new CapabilityError('conflict')
    await this.files.withAccess(
      { trustedWorkspace: { kind: 'local', rootPath: root }, assertCurrent },
      () => this.files.trashPath({ workspacePath: root, targetPath }),
    )
  }
  watchHome(id: string, changed: () => void) {
    let timer: NodeJS.Timeout | undefined
    const off = this.source.subscribe('.cclink-studio/capabilities', (_, relative) => {
      if (relative && relative.split('/')[0] !== id) return
      clearTimeout(timer)
      timer = setTimeout(changed, 350)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }
  subscribe(id: string, listener: () => void) {
    return this.source.subscribe('.cclink-studio/capabilities/' + capabilityId.parse(id), listener)
  }
}
