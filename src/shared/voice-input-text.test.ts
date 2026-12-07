import { describe, expect, it } from 'vitest'
import { voiceInputIpcContracts } from './voice-input-contract'
import { joinInsertion, normalizeRecognizedText } from './voice-input-text'

describe('normalizeRecognizedText', () => {
  it('removes the spaces X-ASR puts around Chinese punctuation', () => {
    expect(normalizeRecognizedText('帮我整理一份周报， 把这周合并的 PR 按功能分类列出来。 ')).toBe(
      '帮我整理一份周报，把这周合并的 PR 按功能分类列出来。',
    )
  })

  it('joins spelled-out acronyms but keeps real words apart', () => {
    expect(normalizeRecognizedText('检查一下 I P C 契约， 顺便看看 preload')).toBe(
      '检查一下 IPC 契约，顺便看看 preload',
    )
    expect(normalizeRecognizedText('跑一下 P N P M type check')).toBe('跑一下 PNPM type check')
    expect(normalizeRecognizedText('GitHub Actions 的日志')).toBe('GitHub Actions 的日志')
  })

  it('drops spaces between Chinese characters', () => {
    expect(normalizeRecognizedText('先 给 结论')).toBe('先给结论')
  })
})

describe('joinInsertion', () => {
  it('adds a space only between two latin words', () => {
    expect(joinInsertion('run pnpm', 'typecheck')).toBe(' typecheck')
    expect(joinInsertion('帮我看下', 'BrowserManager')).toBe('BrowserManager')
    expect(joinInsertion('', 'React', 'component')).toBe('React ')
    expect(joinInsertion('你好', '世界', '。')).toBe('世界')
  })
})

describe('voice input IPC contract', () => {
  const id = '6f1f0c4e-8d7a-4c1e-9b2a-1f2e3d4c5b6a'
  it('accepts a bounded 16-bit PCM chunk', () => {
    expect(voiceInputIpcContracts.push.parseArgs([id, 0, new Uint8Array(3200)])).toHaveLength(3)
  })
  it('rejects oversized, odd-sized, empty or non-binary audio and bad session ids', () => {
    const push = voiceInputIpcContracts.push
    expect(() => push.parseArgs([id, 0, new Uint8Array(32_002)])).toThrow()
    expect(() => push.parseArgs([id, 0, new Uint8Array(3)])).toThrow()
    expect(() => push.parseArgs([id, 0, new Uint8Array(0)])).toThrow()
    expect(() => push.parseArgs([id, 0, [1, 2]])).toThrow()
    expect(() => push.parseArgs(['not-a-uuid', 0, new Uint8Array(2)])).toThrow()
    expect(() => push.parseArgs([id, -1, new Uint8Array(2)])).toThrow()
    expect(() => voiceInputIpcContracts.start.parseArgs([1])).toThrow()
  })
})
