import type { DesignDocument } from '../../../shared/cad/product-design/design-document'

// The host supplies the existing document owner. CAD has no second persistence path.
export interface DesignDocuments {
  read(path: string, root: string): Promise<{ hash: string; document: DesignDocument | null }>
  create(
    input: Pick<DesignDocument['properties'], 'title' | 'resources' | 'assembly'> & {
      root: string
      mode: 'part-edit'
      goal: string
    },
  ): Promise<{ path: string }>
  appendRecord(
    path: string,
    root: string,
    text: string,
    expectedHash?: string,
  ): Promise<{ hash: string }>
  adoptManualStep(
    path: string,
    root: string,
    expectedHash: string,
    record: string,
  ): Promise<unknown>
}
