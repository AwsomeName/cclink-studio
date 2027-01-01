import type { CloudFile } from '../../shared/cloud-storage'
export type Identity = { accountKey: string; email: string; usage?: string; limit?: string }
export type Page = { files: CloudFile[]; next?: string; incomplete: boolean }
export interface CloudStorageProvider {
  readonly kind: 'google-drive' | 'nas' | 's3' | 'webdav'
  readonly capabilities: ReadonlySet<string>
  media(id: string, offset: number): Promise<Response>
  allocate(): Promise<string>
  initiate(parent: string, name: string, id: string, size: number, update: boolean): Promise<string>
  send(
    uri: string,
    size: number,
    offset: number,
    chunk?: Uint8Array<ArrayBuffer>,
  ): Promise<number | 'complete'>
  identity(): Promise<Identity>
  list(parent: string, token?: string, exactName?: string): Promise<Page>
  createFolder(parent: string, name: string): Promise<CloudFile>
  trash(id: string): Promise<void>
  stat(id: string, includeTrashed?: boolean): Promise<CloudFile>
}
