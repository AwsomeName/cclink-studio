// Imported only into the disposable acceptance build. Keep the normal profile out of
// the workbench and use Studio's existing model service, with writes disabled.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CredentialService } from '../src/main/credentials/credential-service'
import { PlaintextCredentialStore } from '../src/main/credentials/plaintext-credential-store'
import { ModelConnections } from '../src/main/credentials/model-connections'
import { APP_USER_DATA_DIR_NAME } from '../src/main/runtime/app-metadata'
import { linkPrefix } from '../src/shared/model-connections'

const readOnly = () => {
  throw Error('Read-only acceptance profile')
}
class ReadOnlyStore extends PlaintextCredentialStore {
  save = readOnly
  ensureDirectory = readOnly
}
export async function useLinkedModel(runtime) {
  const consumer = process.env.CCLINK_TERMINAL_TEST_CONSUMER
  if (!['claude', 'opencode'].includes(consumer) || process.platform !== 'darwin')
    throw Error('Explicit model test required')
  const base = join(homedir(), 'Library/Application Support', APP_USER_DATA_DIR_NAME)
  const store = new ReadOnlyStore(join(base, 'credentials/credentials.json'))
  const service = new CredentialService(store, { copyText: readOnly, openPath: readOnly })
  await service.load()
  const registry = new ModelConnections(
    service,
    () => ({}),
    () => undefined,
  )
  const records = service.listMetadata().filter((r) => r.id.startsWith(linkPrefix))
  service.listMetadata = () => records
  const matches = registry
    .status()
    .items.filter(
      (i) =>
        i.provider === 'deepseek' &&
        i.label === 'DeepSeek 主账户' &&
        i.bindings[consumer]?.model === 'deepseek-flash',
    )
  if (matches.length !== 1)
    throw Error('Expected one linked DeepSeek Flash account, model records: ' + records.length)
  service.listMetadata = () => records.filter((r) => r.id === matches[0].id)
  registry.action = async (input) => (input.action === 'status' ? registry.status() : readOnly())
  runtime.credentialService.connections = registry
}
