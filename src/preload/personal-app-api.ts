import { personalAppIpc, type PersonalAppApi } from '../shared/ipc/personal-app'
import { invokeIpcContract } from './ipc-contract-client'

export const personalAppApi: PersonalAppApi = {
  control: (input) => invokeIpcContract(personalAppIpc.control, input),
}
