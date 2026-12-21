import {
  cclinkAgentHostIpc,
  type CclinkAgentHostApiContract,
} from '../shared/ipc/cclink-agent-host'
import { invokeIpcContract } from './ipc-contract-client'

export const cclinkAgentHostApi: CclinkAgentHostApiContract = {
  getStatus: () => invokeIpcContract(cclinkAgentHostIpc.getStatus),
  enable: () => invokeIpcContract(cclinkAgentHostIpc.enable),
  disable: () => invokeIpcContract(cclinkAgentHostIpc.disable),
  pair: (setupCode) => invokeIpcContract(cclinkAgentHostIpc.pair, setupCode),
  checkForUpdate: () => invokeIpcContract(cclinkAgentHostIpc.checkForUpdate),
  restart: () => invokeIpcContract(cclinkAgentHostIpc.restart),
  identify: () => invokeIpcContract(cclinkAgentHostIpc.identify),
  resetPairing: () => invokeIpcContract(cclinkAgentHostIpc.resetPairing),
}
