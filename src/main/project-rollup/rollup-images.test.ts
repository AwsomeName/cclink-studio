import { it, expect, vi } from 'vitest'
import { reportMedia } from '../daily-report/report-media'
import {
  choosePhotos,
  editorialBase,
  legacyImages,
  reportParts,
  withoutAutomatic,
} from './rollup-images'
import { preservesRewrite } from './rollup-rewrite'
import type { RollupRun } from '../../shared/project-rollup'
import type { TextRequest } from '../agent/text-runtime'

const path = '../../assets/' + 'b'.repeat(64) + '.jpg'
const auto = '![样机电池仓后移](' + path + ')'
const manual = '![人工标注的设计基准](' + path + ')'
const media = reportMedia()
it('separates two upload exercises from actual project tests on the same date', () => {
  const body = [
    '采集截至 2026-12-31 03:11\n隔离副本图片供远程日报上传和预览测试使用。\n![项目进展](a.jpg)',
    '采集截至 2026-12-31 03:16\n配图验收文档用于复核同一天的多图预览。\n![项目进展](b.jpg)',
    '采集截至 2026-12-31 03:20\n电机带载测试效果，记录温升。\n![结果](c.jpg)',
  ].join('\n')
  expect(media.formalDraft('【测试汇报】\n图文预览')).toBe('')
  expect(media.formalDraft('实物温升测试通过\n- 多图上传测试素材')).toBe('实物温升测试通过')
  expect(reportParts('【测试汇报】\n' + body).every((p) => p.test)).toBe(true)
  const parts = reportParts(body)
  expect(parts.map((p) => p.test)).toEqual([true, true, false])
  expect(parts[2].plain).toContain('温升')
  expect(parts[2].plain).not.toContain('c.jpg')
  expect(reportParts(body, true).every((p) => p.test)).toBe(true)
  expect(media.decorative('docs/test-assets/a.png')).toBe(true)
  expect(media.decorative('docs/prototype-board.jpg')).toBe(false)
})
it('checks pixels independently of the name, keeps textured squares and distinguishes changed details', () => {
  const solid = Buffer.alloc(48 * 48 * 3, 255)
  expect(media.inspect(solid, 1024, 1024).reason).toBeTruthy()
  solid.fill(70)
  expect(media.inspect(solid, 900, 600).reason).toBeTruthy()
  const icon = Buffer.from(solid)
  for (let y = 12; y < 36; y++) icon.fill(210, (y * 48 + 12) * 3, (y * 48 + 36) * 3)
  expect(media.inspect(icon, 1254, 1254).reason).toBe('小图或图标')
  const textured = Buffer.from(solid.map((_, i) => (i * 149) % 253))
  const sig = media.inspect(textured, 900, 900).signature!
  expect(sig).toBeTruthy()
  expect(
    media.duplicate(
      media.inspect(
        textured.map((v) => v + 1),
        450,
        450,
      ).signature!,
      [sig],
    ),
  ).toBe(true)
  textured.fill(255, 0, 48 * 12)
  expect(media.duplicate(media.inspect(textured, 900, 900).signature!, [sig])).toBe(false)
})
it('retires only the automatic occurrence and requires the exact approved caption', () => {
  const original = '# 项目\n' + manual + '\n\n' + auto
  expect(preservesRewrite(original, '# 项目\n' + manual, [auto])).toBe(true)
  expect(preservesRewrite(original, '# 项目\n无', [auto])).toBe(false)
  expect(preservesRewrite('# 项目', '# 项目\n' + auto, [], [auto])).toBe(true)
  expect(preservesRewrite('# 项目', '# 项目\n' + manual, [], [auto])).toBe(false)
  expect(preservesRewrite('# 项目', '# 项目\n' + auto + ' ' + auto, [], [auto])).toBe(false)
  expect(withoutAutomatic(auto + '\n' + auto, [auto])).toBe(auto)
  expect(withoutAutomatic('`' + auto + '`\n~~~\n' + auto + '\n~~~\n' + auto, [auto])).toBe(
    '`' + auto + '`\n~~~\n' + auto + '\n~~~\n',
  )
  const old = '![应用图标](' + path + ')'
  const sample = [
    '表格',
    '',
    '日报上传和同日多图预览测试图标',
    '',
    old,
    '',
    auto,
    '',
    '下一段',
    '',
    '',
    '人工留白',
  ].join('\n')
  expect(editorialBase(sample, [old, auto], new Set([path]))).toBe('表格\n\n下一段\n\n\n人工留白')
  expect(legacyImages(old + '\n' + manual, new Set([path]), new Set([path]))).toEqual([old])
})

vi.mock('electron', () => ({
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      resize: () => ({
        toBitmap: () =>
          Buffer.from(
            Array.from({ length: 48 * 48 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 149) % 253)),
          ),
      }),
      toJPEG: () => Buffer.from('preview'),
    }),
  },
}))
it('sends real attachments separately from text, deduplicates and fails closed without vision', async () => {
  const bytes = Buffer.alloc(24)
  bytes[0] = 137
  bytes.writeUInt32BE(900, 16)
  bytes.writeUInt32BE(600, 20)
  const photo = { path, bytes, context: '试装结果', projectId: 'app' }
  const run = { attempts: [] } as unknown as RollupRun
  const signal = new AbortController().signal
  const generate = vi.fn(async (input: TextRequest) => {
    const text = '{"keep":[{"index":0,"caption":"样机电池仓后移"}]}'
    input.validate(text)
    return { text, attempts: [], engine: { slot: 'codex' as const, ms: 1 } }
  })
  const result = await choosePhotos(
    [photo, { ...photo, path: 'copy' }],
    '',
    run,
    ['codex'],
    signal,
    generate,
  )
  expect(generate.mock.calls[0][0].images?.map((i) => i.data)).toEqual([
    Buffer.from('preview').toString('base64'),
  ])
  expect(generate.mock.calls[0][0].prompt).not.toContain(path)
  expect(result.selected).toEqual([{ projectId: 'app', path, caption: '样机电池仓后移' }])
  expect(result.reasons.copy).toBe('重复素材')
  generate.mockRejectedValueOnce(Error('No image support'))
  expect((await choosePhotos([photo], '', run, ['codex'], signal, generate)).selected).toEqual([])
})
