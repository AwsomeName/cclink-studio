import { describe, expect, it, vi } from 'vitest'
import {
  ARTIFACT_INSTRUCTION,
  originalRemotePrompt,
  prepareRemotePrompt,
  SUGGESTION_INSTRUCTION,
  type RemoteSuggestionSource,
} from './prompt-suggestion'

const artifactSuffix = '\n\n[Studio 交付文件提示] ' + ARTIFACT_INSTRUCTION
const suggestionSuffix = '\n\n[Studio 输入框提示] ' + SUGGESTION_INSTRUCTION
const message = '画一张登录页原型图'
const always = () => true

const target = () => ({ signal: new AbortController().signal, publish: vi.fn() })
const enabledSource = () => vi.fn(() => target)

function prepare(
  text: string,
  source?: RemoteSuggestionSource,
  fits: (value: string) => boolean = always,
  includeArtifactHint?: boolean,
) {
  return prepareRemotePrompt(text, source, 'conversation', 'workspace', fits, includeArtifactHint)
}

describe('remote artifact prompt: sending', () => {
  it('states the delivery directory, link format and limits', () => {
    expect(ARTIFACT_INSTRUCTION).toContain('.cache/agent-artifacts/')
    expect(ARTIFACT_INSTRUCTION).toContain('![说明](相对路径)')
    expect(ARTIFACT_INSTRUCTION).toContain('用户明确指定路径时以用户为准')
    expect(ARTIFACT_INSTRUCTION).toContain('不授予任何额外权限')
  })

  it('attaches the artifact hint before the suggestion hint', () => {
    const source = enabledSource()
    const result = prepare(message, source)

    expect(result.text).toBe(message + artifactSuffix + suggestionSuffix)
    expect(result.target).toBe(target)
    expect(source).toHaveBeenCalledTimes(1)
    expect(source).toHaveBeenCalledWith('conversation', 'workspace')
  })
})

describe('remote artifact prompt: switches', () => {
  it.each<[string, RemoteSuggestionSource | undefined]>([
    ['no source is provided', undefined],
    ['the source returns no target', () => undefined],
  ])('keeps the artifact hint when %s', (_name, source) => {
    expect(prepare(message, source)).toEqual({
      text: message + artifactSuffix,
      target: undefined,
    })
  })

  it('leaves dedicated read-only requests untouched', () => {
    expect(prepare(message, undefined, always, false)).toEqual({
      text: message,
      target: undefined,
    })
  })

  it('keeps suggestions working when only the artifact hint is excluded', () => {
    expect(prepare(message, enabledSource(), always, false)).toEqual({
      text: message + suggestionSuffix,
      target,
    })
  })
})

describe('remote artifact prompt: ineligible messages', () => {
  it.each(['', '/compact', '/review 生成一份 PDF'])('sends %j unchanged', (text) => {
    const source = enabledSource()

    expect(prepare(text, source)).toEqual({ text, target: undefined })
    expect(source).not.toHaveBeenCalled()
  })

  it.each([' \n\t', '  /status'])('adds no artifact hint to %j', (text) => {
    expect(prepare(text).text).toBe(text)
  })

  it('still treats a slash inside ordinary text as a normal message', () => {
    const text = '把 docs/a.md 导出为 PDF'
    expect(prepare(text).text).toBe(text + artifactSuffix)
  })
})

describe('remote artifact prompt: length limits', () => {
  const withArtifact = message + artifactSuffix
  const withBoth = withArtifact + suggestionSuffix
  const maxChars = (limit: number) => (value: string) => value.length <= limit

  it('attaches both hints at the exact limit', () => {
    expect(prepare(message, enabledSource(), maxChars(withBoth.length))).toEqual({
      text: withBoth,
      target,
    })
  })

  it('drops the suggestion first and does not request a target', () => {
    const source = enabledSource()

    expect(prepare(message, source, maxChars(withBoth.length - 1))).toEqual({
      text: withArtifact,
      target: undefined,
    })
    expect(source).not.toHaveBeenCalled()
  })

  it('attaches the artifact hint only while it fits completely', () => {
    expect(prepare(message, undefined, maxChars(withArtifact.length)).text).toBe(withArtifact)
    expect(prepare(message, undefined, maxChars(withArtifact.length - 1)).text).toBe(message)
  })

  it('falls back to the suggestion alone when only the artifact hint does not fit', () => {
    const fits = (value: string) => !value.includes(ARTIFACT_INSTRUCTION)

    expect(prepare(message, enabledSource(), fits)).toEqual({
      text: message + suggestionSuffix,
      target,
    })
  })

  it('honors a UTF-8 byte limit', () => {
    const bytes = Buffer.byteLength(withArtifact, 'utf8')
    const maxBytes = (limit: number) => (value: string) => Buffer.byteLength(value, 'utf8') <= limit

    expect(prepare(message, undefined, maxBytes(bytes)).text).toBe(withArtifact)
    expect(prepare(message, undefined, maxBytes(bytes - 1)).text).toBe(message)
  })

  it('never truncates an oversized original', () => {
    const source = enabledSource()
    const text = '长'.repeat(10_000)

    expect(prepare(text, source, maxChars(100))).toEqual({ text, target: undefined })
    expect(source).not.toHaveBeenCalled()
  })
})

describe('remote artifact prompt: restoring', () => {
  const originals = [
    message,
    '  保留首尾空白\n\n',
    '第一行\r\n第二行',
    `引用 ${ARTIFACT_INSTRUCTION} 之后的正文`,
    message + artifactSuffix,
    message + suggestionSuffix,
  ]

  it.each(originals)('round-trips with suggestions on: %j', (text) => {
    expect(originalRemotePrompt(prepare(text, enabledSource()).text)).toBe(text)
  })

  it.each(originals)('round-trips with suggestions off: %j', (text) => {
    expect(originalRemotePrompt(prepare(text).text)).toBe(text)
  })

  it('restores older messages that carry only the suggestion suffix', () => {
    expect(originalRemotePrompt(message + suggestionSuffix)).toBe(message)
  })

  it.each(['', message, '/compact'])('leaves unsuffixed history %j unchanged', (text) => {
    expect(originalRemotePrompt(text)).toBe(text)
  })

  it('does not strip a hint that is incomplete or not at the end', () => {
    const partial = (message + artifactSuffix).slice(0, -1)
    const middle = message + artifactSuffix + '\n补充说明'

    expect(originalRemotePrompt(partial)).toBe(partial)
    expect(originalRemotePrompt(middle)).toBe(middle)
  })
})
