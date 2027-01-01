import { rename } from 'node:fs/promises'
import type { FileGuard } from '../cloud-compute/files'
import { modalPath } from '../../shared/modal-compute'
import { computeFiles } from '../cloud-compute/files'
import { localFile } from '../colab-compute/files'
export type { FileGuard } from '../cloud-compute/files'

const sensitive =
  /(?:^|\/)(?:credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|p12|key|pfx|kdbx))$/i

export const { withInputs, receiveResults: receive } = computeFiles({
  prefix: 'studio-modal-',
  parse: (p) => modalPath.parse(p),
  sensitive,
  localFile,
})

export async function receiveResults(
  root: string,
  output: string,
  check: FileGuard | undefined,
  download: (stage: string) => Promise<string[]>,
  verifyDestination: () => Promise<void>,
) {
  return receive(root, output, check, download, async (stage, target) => {
    await verifyDestination()
    await rename(stage, target)
  })
}
