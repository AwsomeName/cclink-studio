import { describe, expect, it, vi } from 'vitest'
import { parseAgentStreamEvent } from '../../../shared/ipc/agent'
import { parseSettingsUpdate } from '../../../shared/ipc/settings-schema'
import { DEFAULT_SETTINGS } from '../../../shared/settings-constants'
import { promptSuggestionRequest } from '../../../shared/prompt-suggestion'
import { parseManualSuggestion, manualSuggestionPrompt } from './prompt-suggestion'
import { PromptSuggestionLine, publishSuggestion, waitForSuggestion } from './prompt-suggestion'

describe('next prompt boundaries', () => {
  it('bounds the untrusted transcript and rejects extra fields and non-text roles', () => {
    const turn = { role: 'assistant', text: 'hello' }
    const input = {
      requestId: crypto.randomUUID(),
      conversationId: 'agent-default',
      workspaceKey: '/a',
      runId: 'r',
      recentTurns: [turn],
    }
    expect(promptSuggestionRequest.parse(input)).toEqual(input)
    expect(manualSuggestionPrompt([turn as { role: 'assistant'; text: string }])).toContain(
      JSON.stringify([turn]),
    )
    for (const patch of [
      { requestId: 'bad' },
      { runtime: 'codex' },
      { expectedRuntime: 'opencode' },
      { modelId: '../invalid' },
      { modelId: 'a'.repeat(129) },
      { recentTurns: [] },
      { recentTurns: [{ ...turn, role: 'user' }] },
      { recentTurns: [turn, { ...turn, role: 'tool' }] },
      { recentTurns: [{ ...turn, raw: 'unsafe' }] },
      { recentTurns: Array(7).fill(turn) },
      { recentTurns: [{ ...turn, text: 'a'.repeat(1201) }] },
      { recentTurns: Array(4).fill({ ...turn, text: 'a'.repeat(1001) }) },
    ]) {
      expect(promptSuggestionRequest.safeParse({ ...input, ...patch }).success).toBe(false)
    }
  })

  it('unwraps only the manual answer, then applies the same safety checks', () => {
    expect(parseManualSuggestion('**“[[CCLINK_NEXT：继续测试]]”**')).toEqual({
      status: 'ok',
      suggestion: '继续测试',
    })
    expect(parseManualSuggestion('"NONE"').status).toBe('empty')
    for (const text of [
      '**删除文件**',
      '[[CCLINK_NEXT:/run]]',
      'a\nb',
      'x'.repeat(241),
      '[[CCLINK_NEXT:bad',
    ]) {
      expect(parseManualSuggestion(text).status).toBe('filtered')
    }
  })

  it('defaults on, accepts only a boolean and validates the complete source identity', () => {
    expect(DEFAULT_SETTINGS.promptSuggestions).toBe(true)
    expect(parseSettingsUpdate({ promptSuggestions: false })).toEqual({ promptSuggestions: false })
    expect(() => parseSettingsUpdate({ promptSuggestions: 1 })).toThrow()
    const event = {
      type: 'prompt_suggestion',
      suggestion: '再试一次',
      conversationId: 'c',
      workspaceKey: '/dev',
      runId: 'r',
    }
    expect(parseAgentStreamEvent(event)).toEqual(event)
    for (const field of ['conversationId', 'workspaceKey', 'runId', 'suggestion']) {
      expect(parseAgentStreamEvent({ ...event, [field]: '' })).toBeNull()
    }
    expect(parseAgentStreamEvent({ ...event, suggestion: 'x'.repeat(241) })).toBeNull()
  })

  it.each(['\n', '\r\n', '\n  ', '\r\n   '])(
    'separates a trailing hint after %j across chunk boundaries',
    (separator) => {
      const body = '检查完成。\n\n- [x] 移动端\n- [x] 网页端'
      const value = body + separator + '[[CCLINK_NEXT:再试试横屏]]\n'
      for (let cut = 0; cut <= value.length; cut++) {
        const line = new PromptSuggestionLine()
        const output = line.push(value.slice(0, cut)) + line.push(value.slice(cut)) + line.finish()
        expect(output).toBe(body)
        expect(line.suggestion).toBe('再试试横屏')
      }
      const line = new PromptSuggestionLine()
      expect(Array.from(value, (char) => line.push(char)).join('') + line.finish()).toBe(body)
      expect(line.suggestion).toBe('再试试横屏')
    },
  )
  it.each([
    ['正文\n[[CCLINK_NEXT：下一步]]', '下一步'],
    ['正文\n`[[CCLINK_NEXT:带反引号]]`', '带反引号'],
    ['正文\n**[[CCLINK_NEXT:加粗包裹]]**', '加粗包裹'],
    ['正文\n[[CCLINK_NEXT:带句号]]。', '带句号'],
    ['正文\n`[[CCLINK_NEXT:反引号加句号]]`. ', '反引号加句号'],
    ['正文\r\n  [[CCLINK_NEXT:第一句]]\r\n[[CCLINK_NEXT：第二句]]', undefined],
    ['正文\n[[CCLINK_NEXT:第一句]]\n[[CCLINK_NEXT:第二句]]\n', undefined],
    ['正文\n[[CCLINK_NEXT:第一句]]\n\n[[CCLINK_NEXT:第二句]]\n', undefined],
    ['正文\n[[CCLINK_NEXT:同一句]]\n\n[[CCLINK_NEXT:同一句]]\n', '同一句'],
  ])('keeps only an unambiguous hint for %j', (value, expected) => {
    for (let cut = 0; cut <= value.length; cut++) {
      const line = new PromptSuggestionLine()
      const visible = line.push(value.slice(0, cut)) + line.push(value.slice(cut)) + line.finish()
      expect(visible).toBe('正文')
      expect(line.suggestion).toBe(expected)
    }
    const line = new PromptSuggestionLine()
    expect(Array.from(value, (char) => line.push(char)).join('') + line.finish()).toBe('正文')
    expect(line.suggestion).toBe(expected)
  })
  it('strips a standalone marker without leaking, and extracts only when prior body exists', () => {
    const emptyBody = new PromptSuggestionLine()
    expect(emptyBody.push('[[CCLINK_NEXT:单独标记]]\n') + emptyBody.finish()).toBe('')
    expect(emptyBody.suggestion).toBeUndefined()

    const afterBody = new PromptSuggestionLine({ allowStandalone: true })
    expect(
      Array.from('**[[CCLINK_NEXT:后续独立段]]**。', (ch) => afterBody.push(ch)).join('') +
        afterBody.finish(),
    ).toBe('')
    expect(afterBody.suggestion).toBe('后续独立段')
  })
  it('returns the actual bridge publish reason from publishSuggestion', () => {
    const controller = new AbortController()
    expect(
      publishSuggestion({ signal: controller.signal, publish: () => 'not-latest' }, '继续检查'),
    ).toBe('not-latest')
    expect(
      publishSuggestion({ signal: controller.signal, publish: () => 'sent' }, '继续检查'),
    ).toBe('sent')
  })
  it('does not mistake the end of an already streamed sentence for a standalone hint', () => {
    const line = new PromptSuggestionLine()
    const visible =
      line.push('正文的示例是') +
      line.push('[[CCLINK_NEXT:示例]]\n[[CCLINK_NEXT:下一步]]') +
      line.finish()
    expect(visible).toBe('正文的示例是[[CCLINK_NEXT:示例]]')
    expect(line.suggestion).toBe('下一步')
  })
  it('preserves normal whitespace, Markdown examples and nonterminal markers', () => {
    for (const original of [
      '第一行\n[链接](url)\n',
      '保留文字\n[[CCLINK_NEXT:不完整',
      '示例\n[[CCLINK_NEXT:保留]]\n后文',
      '示例\n[[CCLINK_NEXT：保留]]\n[[CCLINK_NEXT:也保留]]\n后文',
      '示例\n[[CCLINK_NEXT:保留]]\n\n[[CCLINK_NEXT:也保留]]\n后文',
      '正文\n`[[CCLINK_NEXT:不对称反引号]]',
      '正文\n*列表项',
      '正文和 [[CCLINK_NEXT:示例]]',
      '正文\r\n    [[CCLINK_NEXT:缩进代码]]',
      '正文\r\n  下一行\r\n',
    ]) {
      const line = new PromptSuggestionLine()
      expect(
        Array.from(original)
          .map((char) => line.push(char))
          .join('') + line.finish(),
      ).toBe(original)
      expect(line.suggestion).toBeUndefined()
    }
  })

  it('drops late results on disable or timeout and releases exactly once', () => {
    vi.useFakeTimers()
    try {
      for (const disable of [true, false]) {
        const controller = new AbortController()
        const close = vi.fn(),
          publish = vi.fn()
        const finish = waitForSuggestion({ signal: controller.signal, publish }, close)
        if (disable) controller.abort()
        else vi.advanceTimersByTime(8000)
        expect(close).toHaveBeenCalledOnce()
        finish('received', '迟到的结果')
        expect(publish).not.toHaveBeenCalled()
        expect(close).toHaveBeenCalledOnce()
      }
    } finally {
      vi.useRealTimers()
    }
  })
  it('discards empty, command, multiline, hidden and sensitive suggestions', () => {
    for (const text of [
      null,
      ' ',
      '/compact',
      '两行\n文本',
      'abc\u202e',
      '确认发布',
      'delete it',
      'x'.repeat(241),
    ]) {
      const publish = vi.fn()
      waitForSuggestion({ signal: new AbortController().signal, publish }, vi.fn())(
        'received',
        text,
      )
      expect(publish).not.toHaveBeenCalled()
    }
  })
})
