import { it, expect, vi } from 'vitest'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  rename,
  realpath,
  symlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { FileService } from '../../fs/file-service'
import { ProductDesignService } from './design-documents'
import { designStep } from './step-design'
import { designAction } from '../../../shared/cad/speaker-fit'
import { runCadScript } from '../cad-script/runner'
const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-design-')))
  profile.path = root
  const files = new FileService({ getActiveWorkspace: () => root })
  const service = new ProductDesignService(files)
  const dir = join(root, '产品设计', '旧底座')
  const path = join(root, '旧设计.work.md')
  const target = join(dir, 'design.json')
  const source = join(root, '底座.step')
  const original = await readFile('scripts/fixtures/part-edit/底座/model.step')
  await mkdir(dir, { recursive: true })
  const hash = sha(original)
  const record = '采纳零件 V1.step · ' + randomUUID() + ' · ' + hash
  const input =
    '---\n' +
    [
      'cclink: work/1',
      'id: ' + randomUUID(),
      'mode: part-edit',
      'title: 旧底座',
      'status: waiting',
      "created: '2026-12-31'",
      'resources: [{path: 产品设计/旧底座, access: write}, {path: 底座.step, access: read}]',
      '---',
      '## 要做什么',
      '原件 底座.step（SHA-256 ' + hash + '），参考外廓。',
      '## 记录',
      '- ' + record,
      '',
    ].join('\n')
  await writeFile(path, input)
  await writeFile(source, original)
  await writeFile(join(dir, 'model.step'), original)
  await writeFile(join(dir, 'V1.step'), original)
  const run = (a: object) =>
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, () =>
      designStep(files, service, root, designAction.parse(a), new AbortController().signal, (job) =>
        runCadScript(job),
      ),
    )
  const convert = (options: object = {}) =>
    run({ kind: 'migrate', path, expectedHash: sha(input), ...options })
  return { root, dir, target, source, path, original, hash, input, record, run, convert }
}
it('checks all versions, redirects only missing originals, reuses only the same bytes and never overwrites', async ({
  onTestFinished,
}) => {
  const { root, dir, target, path, source, original, hash, input, record, convert } =
    await fixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const check = async (reason: RegExp, opts = {}) => {
    await expect(convert(opts)).rejects.toThrow(reason)
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  await writeFile(source, 'changed')
  await check(/原件.*变化|原件.*改变/)
  await rename(source, join(root, '移位.step'))
  await check(/找不到|移位|缺失/)
  await check(/哈希|变化/, { replacement: '移位.step' })
  await writeFile(join(root, '移位.step'), original)
  const ambiguous = input.replace(record, '采纳零件 V1 或 V2')
  await writeFile(path, ambiguous)
  await check(/含糊|记录/, { replacement: '移位.step', expectedHash: sha(ambiguous) })
  await writeFile(path, input)
  await writeFile(join(dir, 'V1.step'), 'changed')
  await check(/V1/, { replacement: '移位.step' })
  await writeFile(join(dir, 'V1.step'), original)
  await symlink(source, join(dir, 'V2.step'))
  await check(/版本|V2/, { replacement: '移位.step' })
  await rm(join(dir, 'V2.step'))
  await writeFile(target, '{}')
  await expect(convert({ replacement: '移位.step' })).rejects.toThrow(/冲突/)
  expect(await readFile(target, 'utf8')).toBe('{}')
  await rm(target)
  const preview = await convert({ replacement: '移位.step', preview: true })
  expect(preview).toMatchObject({ kind: 'migrate', existing: false })
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  await convert({ replacement: '移位.step' })
  const saved = await readFile(target, 'utf8')
  expect(JSON.parse(saved)).toMatchObject({
    migratedFromLegacyPath: '旧设计.work.md',
    migratedFromLegacyHash: sha(input),
    source: { path: '移位.step', hash },
    versions: [{ file: 'V1.step', hash }],
  })
  expect(await convert()).toMatchObject({ kind: 'migrate', existing: true })
  await writeFile(path, input + '\n')
  await expect(convert({ expectedHash: sha(input + '\n') })).rejects.toThrow(/冲突/)
  await writeFile(path, input)
  expect(await readFile(target, 'utf8')).toBe(saved)
  expect(await readFile(join(dir, 'V1.step'))).toEqual(original)
  expect(await readFile(path, 'utf8')).toBe(input)
  await rename(join(root, '移位.step'), source)
  await convert({ replacement: '底座.step' })
  expect(JSON.parse(await readFile(target, 'utf8')).source.path).toBe('底座.step')
}, 60000)
it('creates a working copy, verifies current geometry before V1, keeps trial history separate and refuses pre-existing V files', async ({
  onTestFinished,
}) => {
  const { root, source, run, original } = await fixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const result = await run({ kind: 'import', path: source })
  if (result.kind !== 'import') throw Error('import')
  const path = result.path
  expect(path).toMatch(/\/design.json$/)
  const expectedHash = sha(await readFile(path))
  await expect(
    run({ kind: 'verifyVersion', path, expectedHash, wall: { point: [0, 0, 20], minimum: 50 } }),
  ).rejects.toThrow(/壁厚/)
  const proof = await run({ kind: 'verifyVersion', path, expectedHash })
  if (proof.kind !== 'verifyVersion') throw Error('verify')
  const save = {
    kind: 'saveVersion',
    path,
    expectedHash,
    revision: proof.revision,
    proof: proof.proof,
  }
  const v = join(path, '..', 'V1.step')
  await writeFile(v, 'private')
  await expect(run(save)).rejects.toThrow()
  expect(await readFile(v, 'utf8')).toBe('private')
  await rm(v)
  expect(await run(save)).toMatchObject({ file: 'V1.step' })
  expect(JSON.parse(await readFile(path, 'utf8')).trials).toEqual([])
  expect(await readFile(source)).toEqual(original)
  expect(await readFile(v)).toEqual(original)
}, 60000)

it('stops before importing a legacy design with skipped trial records or unaccounted trial files', async ({
  onTestFinished,
}) => {
  const { root, dir, target, path, original, input, convert } = await fixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  for (const record of [
    '  - 试装件凭据 {}',
    '* 实物试装 · 退回',
    '## 附件\n- 仅供试配 · 试装件凭据 {}',
  ]) {
    const modified = input + record + '\n'
    await writeFile(path, modified)
    await expect(convert({ expectedHash: sha(modified) })).rejects.toThrow(/试装/)
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  const misplaced = input.replace(
    '## 记录',
    '## 试装反馈\n- 实物试装 · 退回 · 试装-旧件.step · SHA-256 ' +
      sha(original) +
      ' · 批次/配件 A\n## 记录',
  )
  await writeFile(path, misplaced)
  await expect(convert({ expectedHash: sha(misplaced) })).rejects.toThrow(/试装/)
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(path, input)
  await writeFile(join(dir, '试装-旧件.step'), original)
  await expect(convert()).rejects.toThrow(/试装/)
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
}, 30000)

it('converts a trial receipt and its ordered results without treating goal text as a receipt', async ({
  onTestFinished,
}) => {
  const { root, dir, path, target, original, hash, input, convert } = await fixture()
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = '试装-原件.step'
  const receipt = {
    file,
    input: hash,
    output: hash,
    fit: {
      shape: 'box',
      width: 10,
      length: 12,
      height: 4,
      x: 0,
      y: 0,
      z: 20,
      axis: '+Z',
      turn: 30,
      clearance: 0.2,
      depth: 3,
      minWall: 1,
      cover: 2,
      source: '卡尺',
    },
  }
  const text =
    input.replace('参考外廓。', '参考外廓，保留试装件凭据。') +
    [
      '- 仅供试配 · 试装件凭据 ' + JSON.stringify(receipt),
      '- 实物试装 · 退回 · ' + file + ' · SHA-256 ' + hash + ' · 批次/配件 A',
      '- 实物试装 · 通过 · ' + file + ' · SHA-256 ' + hash + ' · 批次/配件 B',
    ].join('\n')
  await writeFile(join(dir, file), original)
  await writeFile(path, text)
  await convert({ expectedHash: sha(text) })
  expect(JSON.parse(await readFile(target, 'utf8')).trials).toMatchObject([
    {
      receipt,
      results: [
        { outcome: '退回', detail: 'A' },
        { outcome: '通过', detail: 'B' },
      ],
    },
  ])
  expect(await readFile(path, 'utf8')).toBe(text)
}, 30000)
