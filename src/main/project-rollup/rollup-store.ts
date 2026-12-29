import { mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { z } from 'zod'
import {
  rollupCandidate,
  rollupSettings,
  rollupState,
  type RollupCandidate,
  type RollupState,
  type RollupSettings,
} from '../../shared/project-rollup'
import { readRegular, writeAtomic } from '../workspace/hub-journal-markdown'

export async function privateDir(root: string, ...names: string[]) {
  let dir = await realpath(root)
  for (const name of names) {
    dir = join(dir, name)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if ((await realpath(dir)) !== dir) throw Error('汇总目录包含符号链接')
  }
  return dir
}
async function read<T>(file: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  try {
    return schema.parse(JSON.parse(await readRegular(file)))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      const damaged = (await readdir(dirname(file))).find((name) =>
        name.startsWith(basename(file) + '.damaged-'),
      )
      if (damaged) throw Error('汇总记录损坏，原件已隔离，请检查 ' + damaged)
      return fallback
    }
    if (e instanceof SyntaxError || e instanceof z.ZodError) {
      await rename(file, file + '.damaged-' + Date.now())
      throw Error('汇总记录损坏，原件已隔离，请检查 ' + file.split('/').at(-1))
    }
    throw e
  }
}
export class RollupStore {
  constructor(
    private root: string,
    private key: string,
    private check: () => void = () => {},
  ) {}
  private async file(name: string, date?: string) {
    const dir = await privateDir(
      this.root,
      'project-panorama',
      this.key,
      date ? 'pending' : 'rollup',
    )
    return join(dir, (date ? z.iso.date().parse(date) : name) + '.json')
  }
  async settings() {
    return read<RollupSettings>(await this.file('settings'), rollupSettings, {
      version: 1,
      time: '01:00',
      preferredEngine: 'follow',
      autoEnabled: false,
    })
  }
  async state() {
    return read<RollupState>(await this.file('state'), rollupState, {
      consumed: [],
      archive: 'not-applicable',
      late: [],
    })
  }
  async pending(date: string) {
    return read<RollupCandidate | undefined>(await this.file('', date), rollupCandidate, undefined)
  }
  async saveState(state: RollupState) {
    await writeAtomic(
      await this.file('state'),
      JSON.stringify(rollupState.parse(state)),
      this.check,
    )
  }
  async saveSettings(settings: RollupSettings) {
    await writeAtomic(
      await this.file('settings'),
      JSON.stringify(rollupSettings.parse(settings)),
      this.check,
    )
  }
  async savePending(candidate: RollupCandidate) {
    await writeAtomic(
      await this.file('', candidate.date),
      JSON.stringify(rollupCandidate.parse(candidate)),
      this.check,
    )
  }
  async discard(date: string) {
    const file = await this.file('', date)
    this.check()
    await rm(file, { force: true })
  }
}
