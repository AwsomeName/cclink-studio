import { defineIpcCall } from './contract'
import type {
  CodexHostMachine,
  CodexHostProjectList,
  CodexHostWorkspaceResult,
} from '../codexhost-workspace'

export interface CodexHostWorkspaceApiContract {
  listMachines(): Promise<CodexHostWorkspaceResult<CodexHostMachine[]>>
  listProjects(input: {
    machineId: string
  }): Promise<CodexHostWorkspaceResult<CodexHostProjectList>>
}

/** Picker for CodexHost remote workspaces. File access goes through the generic `remote:*` calls. */
export const codexHostWorkspaceIpc = {
  listMachines: defineIpcCall<[], CodexHostWorkspaceResult<CodexHostMachine[]>>(
    'codexhost-workspace:list-machines',
  ),
  listProjects: defineIpcCall<
    [{ machineId: string }],
    CodexHostWorkspaceResult<CodexHostProjectList>
  >('codexhost-workspace:list-projects'),
}
