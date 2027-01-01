import { z } from 'zod'
import {
  connectionInput,
  commandInput,
  type CommandInput,
  queryInput,
  type ConnectionInput,
  type QueryInput,
  type CloudResult,
} from '../cloud-storage'
import { defineIpcInvoke } from './contract'
const invalid = (): CloudResult => ({
  ok: false,
  code: 'input',
  stage: 'ipc',
  retryable: false,
  safeMessage: '云盘参数无效',
  nextAction: '请检查输入',
})
export const cloudStorageIpc = {
  connection: defineIpcInvoke<[ConnectionInput], CloudResult>(
    'cloud-storage:connection',
    (args) => z.tuple([connectionInput]).parse(args),
    invalid,
  ),
  command: {
    ...defineIpcInvoke<[CommandInput], CloudResult>(
      'cloud-storage:command',
      (args) => z.tuple([commandInput]).parse(args),
      invalid,
    ),
    foreground: 'local-root' as const,
  },
  query: defineIpcInvoke<[QueryInput], CloudResult>(
    'cloud-storage:query',
    (args) => z.tuple([queryInput]).parse(args),
    invalid,
  ),
}
export const cloudStorageIpcEvents = { changed: 'cloud-storage:changed' } as const
export interface CloudStorageApi {
  connection(input: ConnectionInput): Promise<CloudResult>
  command(input: CommandInput): Promise<CloudResult>
  query(input: QueryInput): Promise<CloudResult>
  onChanged(callback: () => void): () => void
}
