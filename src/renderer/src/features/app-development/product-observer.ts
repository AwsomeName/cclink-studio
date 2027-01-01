import { observeProject } from '../workspace-open/project-observer'
import type { ProductScan } from '@shared/app-development'
import type { FsApiContract } from '@shared/ipc/fs'
import { sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'

/** One activation, one published snapshot. A notification is never a move instruction. */
export function observeProduct(
  fs: Pick<FsApiContract, 'watchDir' | 'scanProduct' | 'cancelProductScan'>,
  ref: ProjectRef,
  generation: number,
  publish: (snapshot: ProductScan | null, notice: string) => void,
  pending: () => void,
  displayedSequence?: () => number | undefined,
) {
  return observeProject(
    fs,
    ref,
    'product',
    async (id) => {
      const result = await fs.scanProduct(ref, id, displayedSequence?.())
      if (
        !sameWorkspaceIdentity(result.workspaceRef, ref) ||
        result.activationGeneration !== generation
      )
        throw Error('扫描项目已切换')
      if (result.status === 'error') throw Error(result.issues.join('；') || '产品资料读取失败')
      return result
    },
    (id) => fs.cancelProductScan(id),
    publish,
    pending,
  )
}
