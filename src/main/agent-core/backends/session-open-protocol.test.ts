import { describe, expect, it } from 'vitest'
import {
  hasNewSessionIntent,
  NewSessionActionLine,
  parseNewSessionPayload,
  projectNewSessionText,
  stripRemoteNewSessionHint,
  withRemoteNewSessionHint,
} from './session-open-protocol'
import { originalRemotePrompt, prepareRemotePrompt } from './prompt-suggestion'

describe('session-open-protocol', () => {
  it.each([
    ['新开一个会话，我单独讨论claude-agent-sdk的问题', true],
    ['帮我另起一个对话，把刚才的排查结论带过去', true],
    ['新建窗口，我想单独聊一下架构', true],
    ['开个新会话用 claude 看看这个报错', true],
    ['帮我开一个窗口单独讨论 claude-agent-sdk', true],
    ['换个新会话聊这个重构', true],
    ['Please open a new session to discuss the auth refactor', true],
    ['start a separate chat for this migration', true],
    ['帮我总结这个网页的内容', false],
    ['请检查 src/main 下所有引用 claude-agent-sdk 的文件', false],
    ['/compact', false],
    ['', false],
  ])('detects explicit new-session intent for %j -> %s', (input, expected) => {
    expect(hasNewSessionIntent(input)).toBe(expected)
  })

  it('attaches remote new-session hint only when intent matches and restores original prompt verbatim', () => {
    const ordinary = prepareRemotePrompt(
      '帮我看一下这个文件的结构',
      undefined,
      'conv-1',
      'ws-1',
      () => true,
      true,
      true,
    )
    expect(ordinary.allowNewSession).toBeUndefined()
    expect(ordinary.text).not.toContain('[Studio 新建会话提示]')
    expect(originalRemotePrompt(ordinary.text)).toBe('帮我看一下这个文件的结构')

    const requested = prepareRemotePrompt(
      '新开一个会话，我单独讨论 claude-agent-sdk 的问题',
      undefined,
      'conv-1',
      'ws-1',
      () => true,
      true,
      true,
    )
    expect(requested.allowNewSession).toBe(true)
    expect(requested.text).toContain('[Studio 新建会话提示]')
    expect(requested.text).not.toContain('[Studio 输入框提示]')
    expect(originalRemotePrompt(requested.text)).toBe(
      '新开一个会话，我单独讨论 claude-agent-sdk 的问题',
    )
  })

  it('supports hint stripping when size limit rejects attachment', () => {
    const res = withRemoteNewSessionHint('新开一个会话聊下方案', (v) => v.length < 30)
    expect(res.enabled).toBe(false)
    expect(res.text).toBe('新开一个会话聊下方案')
    expect(stripRemoteNewSessionHint(res.text)).toBe('新开一个会话聊下方案')
  })

  it('parses valid JSON payload and normalizes harness aliases', () => {
    expect(
      parseNewSessionPayload(
        JSON.stringify({
          title: '  Claude SDK 评估  ',
          prompt: '核查 @anthropic-ai/claude-agent-sdk 依赖',
          send: true,
          harness: 'agy',
        }),
      ),
    ).toEqual({
      title: 'Claude SDK 评估',
      prompt: '核查 @anthropic-ai/claude-agent-sdk 依赖',
      send: true,
      harness: 'antigravity',
    })

    // send omitted with non-empty prompt defaults to send=true (matches local MCP tool)
    expect(parseNewSessionPayload(JSON.stringify({ prompt: '直接开聊' }))).toEqual({
      prompt: '直接开聊',
      send: true,
    })

    // send=false explicitly stays draft mode
    expect(parseNewSessionPayload(JSON.stringify({ prompt: '仅填草稿', send: false }))).toEqual({
      prompt: '仅填草稿',
      send: false,
    })

    // send=true without prompt downgrades to draft mode (send=false)
    expect(parseNewSessionPayload(JSON.stringify({ title: '空白窗口', send: true }))).toEqual({
      title: '空白窗口',
      send: false,
    })

    // Unknown fields or invalid JSON are rejected
    expect(parseNewSessionPayload('{bad json')).toBeUndefined()
    expect(parseNewSessionPayload(JSON.stringify({ unknown: 1 }))).toBeUndefined()
  })

  it('strips trailing [[CCLINK_NEW_SESSION:...]] cleanly across streaming chunks', () => {
    const line = new NewSessionActionLine()
    const payload = JSON.stringify({
      title: 'Claude SDK 讨论',
      prompt: '讨论 SDK 合规方案',
      send: true,
    })
    const full = `已为你新开会话。\n[[CCLINK_NEW_SESSION:${payload}]]\n`
    let visible = ''
    for (let i = 0; i < full.length; i += 7) {
      visible += line.push(full.slice(i, i + 7))
    }
    visible += line.finish()

    expect(visible).toBe('已为你新开会话。')
    expect(line.action).toEqual({
      title: 'Claude SDK 讨论',
      prompt: '讨论 SDK 合规方案',
      send: true,
    })
  })

  it('preserves ordinary prose mentioning [[CCLINK_NEW_SESSION:...]] in the middle', () => {
    const sample =
      '协议格式是\n[[CCLINK_NEW_SESSION:{"title":"demo"}]]\n后面还有正文说明，不应触发。'
    const projected = projectNewSessionText(sample, true)
    expect(projected.text).toBe(sample)
    expect(projected.action).toBeUndefined()

    const withBlankLine =
      '已为你打开新会话。\n\n[[CCLINK_NEW_SESSION:{"title":"t","prompt":"p","send":true}]]\n'
    const stripped = projectNewSessionText(withBlankLine, true)
    expect(stripped.text).toBe('已为你打开新会话。')
    expect(stripped.action).toEqual({ title: 't', prompt: 'p', send: true })
  })
})
