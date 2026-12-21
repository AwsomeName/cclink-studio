import { bindIpcParser, bindNoArgsIpc } from './contract'
import { cclinkAgentHostIpc } from './cclink-agent-host'

/** Same shape the Agent accepts: CC-<code>@<environment>. */
const SETUP_CODE = /^CC-[A-Za-z0-9-]{3,64}@[a-z0-9-]{1,64}$/

export const cclinkAgentHostIpcContracts = {
  getStatus: bindNoArgsIpc(cclinkAgentHostIpc.getStatus),
  enable: bindNoArgsIpc(cclinkAgentHostIpc.enable),
  disable: bindNoArgsIpc(cclinkAgentHostIpc.disable),
  pair: bindIpcParser(cclinkAgentHostIpc.pair, (args): [setupCode: string] => {
    const code = args.length === 1 && typeof args[0] === 'string' ? args[0].trim() : ''
    // The rejected value is never echoed: a setup code is a one-time credential.
    if (!SETUP_CODE.test(code)) throw new Error('配对码格式不正确，应类似 CC-XXXX@环境名')
    return [code]
  }),
  checkForUpdate: bindNoArgsIpc(cclinkAgentHostIpc.checkForUpdate),
  restart: bindNoArgsIpc(cclinkAgentHostIpc.restart),
  identify: bindNoArgsIpc(cclinkAgentHostIpc.identify),
  resetPairing: bindNoArgsIpc(cclinkAgentHostIpc.resetPairing),
} as const
