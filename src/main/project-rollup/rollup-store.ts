import { editorialBase, legacyImages, withoutAutomatic } from './rollup-images'
import { mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { z } from 'zod'
import {
  rollupCandidate,
  rollupSettings,
  rollupState,
  rollupWrite,
  type RollupWrite,
  type RollupCandidate,
  type RollupState,
  type RollupSettings,
} from '../../shared/project-rollup'
import { type JournalDocuments, readRegular, writeAtomic } from '../workspace/hub-journal-markdown'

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
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    if (
      e instanceof SyntaxError ||
      e instanceof z.ZodError ||
      (e as NodeJS.ErrnoException).code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
    ) {
      await rename(file, file + '.corrupt-' + Date.now()).catch((err) => {
        if (err.code !== 'ENOENT') throw err
      })
      return fallback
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
  async recoveryWarning(date: string) {
    const damaged: string[] = []
    for (const file of [await this.file('state'), await this.file('', date)]) {
      const targets =
        basename(file) === 'state.json' ? ['state.json', 'settings.json'] : [basename(file)]
      for (const name of await readdir(dirname(file))) {
        if (
          targets.some((target) => name.startsWith(target + '.')) &&
          /\.(corrupt|damaged)-\d+$/.test(name)
        )
          damaged.push(name)
      }
    }
    if (damaged.length) return '汇总记录损坏，原件已隔离，请核对 ' + damaged.join('、')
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
  async carry(docs: JournalDocuments, from: string, to: string, previousRun?: RollupState['run']) {
    const { written, run } = await this.state()
    if (written?.date !== from) return docs.carry(from, to)
    if (written.automaticImages !== undefined) {
      const tracked = written.automaticImages
      return docs.carry(from, to, (saved) => withoutAutomatic(saved, tracked))
    }
    // Before provenance was stored, corroborate the writer's diff with the prior report evidence.
    const prior = previousRun ?? run
    if (prior?.date !== from) return docs.carry(from, to)
    const last = await this.last()
    const paths = new Set(prior.branches.flatMap((b) => b.images ?? []))
    if (!paths.size || last?.date !== from || last.undone) return docs.carry(from, to)
    const retired = legacyImages(last.after, paths, new Set(), last.before)
    return docs.carry(from, to, (saved) => editorialBase(saved, retired, paths))
  }
  async last() {
    return read<RollupWrite | undefined>(await this.file('last'), rollupWrite, undefined)
  }
  async saveLast(write: RollupWrite) {
    await writeAtomic(await this.file('last'), JSON.stringify(rollupWrite.parse(write)), this.check)
  }
  async pending(date: string) {
    return read<RollupCandidate | undefined>(
      await this.file('', date),
      rollupCandidate.refine((v) => v.date === date),
      undefined,
    )
  }
  async saveEvidence(runId: string, evidence: object) {
    const dir = await privateDir(this.root, 'project-panorama', this.key, 'evidence')
    await writeAtomic(
      join(dir, z.uuid().parse(runId) + '.json'),
      JSON.stringify(evidence),
      this.check,
    )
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
