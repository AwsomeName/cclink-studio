import { personalAppIpc, type PersonalAppApi } from '../shared/ipc/personal-app'
import { invokeIpcContract } from './ipc-contract-client'

export const personalAppApi: PersonalAppApi = {
  frontend: (input) => invokeIpcContract(personalAppIpc.frontend, input),
  workspace: (input) => invokeIpcContract(personalAppIpc.workspace, input),
  control: (input) => invokeIpcContract(personalAppIpc.control, input),
}
