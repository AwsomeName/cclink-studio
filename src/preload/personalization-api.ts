import { personalizationIpc, type PersonalizationApiContract } from '../shared/ipc/personalization'
import { invokeIpcContract } from './ipc-contract-client'

export const personalizationApi: PersonalizationApiContract = {
  getAppearance: () => invokeIpcContract(personalizationIpc.getAppearance),
  getDesktopAlias: () => invokeIpcContract(personalizationIpc.getDesktopAlias),
  chooseIcon: () => invokeIpcContract(personalizationIpc.chooseIcon),
  save: (input) => invokeIpcContract(personalizationIpc.save, input),
  createDesktopAlias: (action) => invokeIpcContract(personalizationIpc.createDesktopAlias, action),
  revealDesktopAlias: () => invokeIpcContract(personalizationIpc.revealDesktopAlias),
}
