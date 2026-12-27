import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  type ActivationFile,
  ScheduledTaskServiceError,
  parseActivationFile,
  isMissingFileError,
  serializeTaskJson,
} from './scheduled-task-storage-codec'

export class ScheduledTaskActivationStore {
  constructor(private readonly activationFilePath: string) {}
  async load(): Promise<ActivationFile> {
    const parsed = parseActivationFile(JSON.parse(await readFile(this.activationFilePath, 'utf8')))
    if (parsed.migrated) await this.write(parsed.file)
    return parsed.file
  }
  async write(file: ActivationFile): Promise<void> {
    const backupPath = this.activationFilePath + '.bak'
    const tempPath = this.activationFilePath + '.' + process.pid + '.tmp'
    try {
      await mkdir(dirname(this.activationFilePath), { recursive: true })
      try {
        if ((await stat(this.activationFilePath)).isFile()) {
          await copyFile(this.activationFilePath, backupPath)
        }
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
      await writeFile(tempPath, serializeTaskJson(file), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      await rename(tempPath, this.activationFilePath)
    } catch {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_WRITE_FAILED',
        '本机启用状态写入失败',
        '确认磁盘空间充足后重试',
      )
    }
  }
}
