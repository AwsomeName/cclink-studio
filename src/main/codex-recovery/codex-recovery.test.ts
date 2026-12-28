import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAgentMessageWithContext } from '../agent/message-context'
import { STUDIO_CODEX_ORIGINATOR } from '../usage/model-usage-codex-import'
import {
  codexRecoveredAssistantMessageId,
  codexRecoveredUserMessageId,
  compareRolloutTranscript,
  type SavedConversationInput,
} from './compare'
import { CodexRecoveryService } from './codex-recovery-service'
import {
  extractStudioUserText,
  parseRolloutTranscript,
  type RolloutTranscript,
} from './rollout-transcript'

let tempRoot = ''
let codexHome = ''
let workspaceDir = ''

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'studio-codex-recovery-'))
  codexHome = join(tempRoot, 'codex-home')
  workspaceDir = join(tempRoot, 'workspace')
  mkdirSync(join(codexHome, 'sessions', '2026', '12', '13'), { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
})

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

function writeRolloutFile(
  fileName: string,
  lines: string[],
  options: { trailingNewline?: boolean; archived?: boolean } = {},
): string {
  const folder = options.archived
    ? join(codexHome, 'archived_sessions')
    : join(codexHome, 'sessions', '2026', '12', '13')
  mkdirSync(folder, { recursive: true })
  const filePath = join(folder, fileName)
  const body = lines.join('\n') + (options.trailingNewline === false ? '' : '\n')
  writeFileSync(filePath, body, 'utf8')
  return filePath
}

function sessionMetaLine(
  id: string,
  cwd: string,
  originator = STUDIO_CODEX_ORIGINATOR,
  timestamp = '2026-12-13T10:00:00.000Z',
): string {
  return JSON.stringify({
    timestamp,
    type: 'session_meta',
    payload: { id, cwd, originator },
  })
}

describe('parseRolloutTranscript', () => {
  it('supports both legacy event_msg and new item_completed rollouts without duplication', async () => {
    const wrappedPrompt = buildAgentMessageWithContext('请读取 README 并修改标题', {
      resources: [
        {
          id: 'file:README.md',
          kind: 'file',
          label: 'README.md',
          ref: { type: 'file', path: join(workspaceDir, 'README.md') },
        },
      ],
    })

    const legacyFile = writeRolloutFile('rollout-legacy-thread-1.jsonl', [
      sessionMetaLine('thread-legacy', workspaceDir),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 't-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.100Z',
        type: 'turn_context',
        payload: { turn_id: 't-1', cwd: workspaceDir },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.200Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'developer',
          content: [{ type: 'input_text', text: '你在 CCLink Studio 内运行。' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.300Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: `<environment_context>\n  <cwd>${workspaceDir}</cwd>\n</environment_context>`,
            },
          ],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.350Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: [
                `# AGENTS.md instructions for ${workspaceDir}`,
                '',
                '<INSTRUCTIONS>',
                'keep clean',
                '</INSTRUCTIONS>',
              ].join('\n'),
            },
          ],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.400Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: wrappedPrompt }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.450Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: wrappedPrompt },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.000Z',
        type: 'response_item',
        payload: { type: 'reasoning', encrypted_content: 'ENCRYPTED_BLOB' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.500Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '我先查看文件。' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.550Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: '我先查看文件。' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:03.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'call-mcp-1',
          name: 'mcp__cclink_studio__editor_read',
          arguments: JSON.stringify({ path: 'README.md' }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:03.500Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'call-mcp-1',
          output: '# 旧标题\n',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:04.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '已读取完毕。' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:04.100Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: '已读取完毕。' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:04.200Z',
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          turn_id: 't-1',
          last_agent_message: '已读取完毕。',
        },
      }),
    ])

    const modernHybridFile = writeRolloutFile('rollout-modern-thread-2.jsonl', [
      sessionMetaLine('thread-modern', workspaceDir),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 't-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.400Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: wrappedPrompt }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.450Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            id: 'u-1',
            type: 'userMessage',
            content: [{ type: 'text', text: wrappedPrompt }],
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.500Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          id: 'a-1',
          content: [{ type: 'output_text', text: '我先查看文件。' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.550Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: { id: 'a-1', type: 'agentMessage', text: '我先查看文件。' },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:03.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'call-mcp-1',
          name: 'mcp__cclink_studio__editor_read',
          arguments: JSON.stringify({ path: 'README.md' }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:03.500Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'call-mcp-1',
          output: '# 旧标题\n',
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:03.600Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            id: 'call-mcp-1',
            type: 'mcpToolCall',
            server: 'cclink_studio',
            tool: 'editor_read',
            status: 'completed',
            arguments: { path: 'README.md' },
            result: '# 旧标题\n',
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:04.000Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-1',
          item: {
            id: 'a-2',
            type: 'AgentMessage',
            content: [{ type: 'Text', text: '已读取完毕。' }],
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:04.200Z',
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          turn_id: 't-1',
          last_agent_message: '已读取完毕。',
        },
      }),
    ])

    const legacy = await parseRolloutTranscript(legacyFile)
    const modern = await parseRolloutTranscript(modernHybridFile)

    expect(legacy).not.toBeNull()
    expect(modern).not.toBeNull()
    expect(legacy?.turns).toHaveLength(1)
    expect(modern?.turns).toEqual(legacy?.turns)
    expect(legacy?.turns[0]).toEqual({
      turnId: 't-1',
      startedAt: Date.parse('2026-12-13T10:00:01.000Z'),
      user: { text: '请读取 README 并修改标题' },
      content: [
        { type: 'text', text: '我先查看文件。' },
        {
          type: 'tool_use',
          id: 'call-mcp-1',
          name: 'editor_read',
          input: { path: 'README.md' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'call-mcp-1',
          content: '# 旧标题\n',
          is_error: false,
        },
        { type: 'text', text: '已读取完毕。' },
      ],
      completedAt: Date.parse('2026-12-13T10:00:04.200Z'),
      completed: true,
    })
  })

  it('formats tool outputs from both string and list payloads and matches local-codex-backend shapes', async () => {
    const patch = [
      '*** Begin Patch',
      '*** Update File: src/a.ts',
      '@@',
      '-old',
      '+new',
      '*** Add File: src/b.ts',
      '+hello',
      '*** End Patch',
    ].join('\n')

    const file = writeRolloutFile('rollout-tools-thread-3.jsonl', [
      sessionMetaLine('thread-tools', workspaceDir),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:00.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'turn-tools' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:00.100Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [
            {
              type: 'input_text',
              text: [
                `# Project instructions for ${workspaceDir}`,
                '<INSTRUCTIONS>',
                'rule',
                '</INSTRUCTIONS>',
                '',
                '执行命令并打补丁',
              ].join('\n'),
            },
          ],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:01.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          call_id: 'call-cmd',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: 'pnpm test' }),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:02.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'call-cmd',
          output: [
            'Chunk ID: 1a2b',
            'Wall time: 0.2s',
            'Process exited with code 0',
            'Original token count: 5',
            'Output:',
            'PASS all tests',
          ].join('\n'),
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:03.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          call_id: 'call-patch',
          name: 'apply_patch',
          input: patch,
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:04.000Z',
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'call-patch',
          output: [
            { type: 'input_text', text: 'Updated src/a.ts' },
            { type: 'input_text', text: 'Added src/b.ts' },
          ],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:01:05.000Z',
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          turn_id: 'turn-tools',
          last_agent_message: '全部完成',
        },
      }),
    ])

    const transcript = await parseRolloutTranscript(file)
    expect(transcript?.turns[0]?.user.text).toBe('执行命令并打补丁')
    expect(transcript?.turns[0]?.content).toEqual([
      {
        type: 'tool_use',
        id: 'call-cmd',
        name: 'commandExecution',
        input: { command: 'pnpm test' },
      },
      {
        type: 'tool_result',
        tool_use_id: 'call-cmd',
        content: 'PASS all tests',
        is_error: false,
      },
      {
        type: 'tool_use',
        id: 'call-patch',
        name: 'fileChange',
        input: {
          changes: [
            { path: 'src/a.ts', kind: { type: 'update', move_path: null } },
            { path: 'src/b.ts', kind: { type: 'add' } },
          ],
        },
      },
      {
        type: 'tool_result',
        tool_use_id: 'call-patch',
        content: 'Updated src/a.ts\nAdded src/b.ts',
        is_error: false,
      },
      { type: 'text', text: '全部完成' },
    ])
  })

  it.each(['短工作', '能力'])('unwraps %s context in restored user messages', (label) => {
    expect(
      extractStudioUserText(
        [
          `CCLink Studio ${label}上下文（由 Studio 附加，不是用户原话）：`,
          '- 短工作：测试',
          '',
          '用户消息：',
          '只改这一处',
        ].join('\n'),
      ),
    ).toBe('只改这一处')
  })

  it('splits mid-turn steer messages into deterministic sub-turns and unwraps Studio prefixes', async () => {
    const file = writeRolloutFile('rollout-steer-thread-4.jsonl', [
      sessionMetaLine('thread-steer', workspaceDir),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:00.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 't-main' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:00.100Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '先改 A' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:01.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '正在改 A' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:02.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '顺便把 B 也改了' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:02.050Z',
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't-main',
          item: {
            id: 'u-steer',
            type: 'userMessage',
            content: [{ type: 'text', text: '顺便把 B 也改了' }],
          },
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:03.000Z',
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'A 和 B 都改好了' }],
        },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:02:03.500Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 't-main' },
      }),
    ])

    const transcript = await parseRolloutTranscript(file)
    expect(transcript?.turns.map((turn) => ({ id: turn.turnId, user: turn.user.text }))).toEqual([
      { id: 't-main', user: '先改 A' },
      { id: 't-main:steer-1', user: '顺便把 B 也改了' },
    ])
    expect(transcript?.turns[0]?.content).toEqual([{ type: 'text', text: '正在改 A' }])
    expect(transcript?.turns[1]?.content).toEqual([{ type: 'text', text: 'A 和 B 都改好了' }])
  })

  it('counts malformed middle lines, skips an incomplete trailing half-line, and stops immediately for non-Studio files', async () => {
    const partialAndBroken = writeRolloutFile(
      'rollout-broken-thread-5.jsonl',
      [
        sessionMetaLine('thread-broken', workspaceDir),
        '{corrupted-json-line-1}',
        JSON.stringify({
          timestamp: '2026-12-13T10:03:00.000Z',
          type: 'event_msg',
          payload: { type: 'task_started', turn_id: 't-ok' },
        }),
        'not-an-object',
        JSON.stringify({
          timestamp: '2026-12-13T10:03:01.000Z',
          type: 'event_msg',
          payload: { type: 'user_message', message: '保留正常轮次' },
        }),
        JSON.stringify({
          timestamp: '2026-12-13T10:03:02.000Z',
          type: 'event_msg',
          payload: { type: 'agent_message', message: '正常回复' },
        }),
        '{"timestamp":"2026-12-13T10:03:03.000Z","type":"event_msg","payload":{"type":"user_mes',
      ],
      { trailingNewline: false },
    )

    const parsed = await parseRolloutTranscript(partialAndBroken)
    expect(parsed).toMatchObject({
      threadId: 'thread-broken',
      invalidLines: 2,
      partialLastLine: true,
    })
    expect(parsed?.turns).toHaveLength(1)
    expect(parsed?.turns[0]?.user.text).toBe('保留正常轮次')

    // Trailing oversized/broken payload must never be reached when line 1 is not Studio.
    const externalFile = writeRolloutFile('rollout-external-thread-6.jsonl', [
      sessionMetaLine('thread-external', workspaceDir, 'Codex Desktop'),
      '{broken-after-first-line',
    ])
    expect(await parseRolloutTranscript(externalFile)).toBeNull()
  })
})

describe('compareRolloutTranscript', () => {
  function sampleTranscript(turns: RolloutTranscript['turns']): RolloutTranscript {
    return {
      threadId: 'thread-100',
      cwd: '/workspace/demo',
      turns,
      invalidLines: 0,
      partialLastLine: false,
    }
  }

  it('appends missing turns with deterministic ids, monotonic timestamps, and omitted derivable rawText, then becomes up-to-date on repeat', () => {
    const transcript = sampleTranscript([
      {
        turnId: 'turn-1',
        startedAt: 1_000,
        user: { text: '第一问' },
        content: [{ type: 'text', text: '第一答' }],
        completedAt: 1_500,
        completed: true,
      },
      {
        turnId: 'turn-2',
        startedAt: 2_000,
        user: { text: '第二问' },
        content: [{ type: 'text', text: '第二答' }],
        completedAt: 2_000,
        completed: true,
      },
      {
        turnId: 'turn-3',
        startedAt: 2_000,
        user: { text: '第三问' },
        content: [{ type: 'text', text: '第三答' }],
        completedAt: 2_000,
        completed: true,
      },
    ])

    const saved: SavedConversationInput = {
      id: 'conv-1',
      title: '已有会话',
      sessionId: 'thread-100',
      updatedAt: 5_000,
      messages: [
        {
          id: 'welcome',
          role: 'assistant',
          content: [{ type: 'text', text: '欢迎' }],
          timestamp: 900,
        },
        {
          id: 'user-local-1',
          role: 'user',
          content: [{ type: 'text', text: '第一问' }],
          timestamp: 5_000,
        },
        {
          id: 'asst-local-1',
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '本地保存的推理摘要' },
            { type: 'text', text: '第一答' },
          ],
          timestamp: 5_100,
        },
      ],
    }

    const plan = compareRolloutTranscript(transcript, [saved])
    expect(plan.kind).toBe('append')
    if (plan.kind !== 'append') throw new Error('expected append')

    expect(plan.preselected).toBe(true)
    expect(plan.missingTurns).toBe(2)
    // Turn 1 assistant already complete (with local thinking): keep original message untouched.
    expect(plan.messages[2]).toEqual(saved.messages?.[2])
    expect(plan.messages.slice(3).map((message) => message.id)).toEqual([
      codexRecoveredUserMessageId('turn-2'),
      codexRecoveredAssistantMessageId('turn-2'),
      codexRecoveredUserMessageId('turn-3'),
      codexRecoveredAssistantMessageId('turn-3'),
    ])
    for (const appended of plan.messages.slice(3)) {
      expect('rawText' in appended).toBe(false)
    }
    for (let i = 1; i < plan.messages.length; i += 1) {
      expect(plan.messages[i]!.timestamp).toBeGreaterThan(plan.messages[i - 1]!.timestamp)
    }

    // Repeat execution with updated messages must report up-to-date and never duplicate ids.
    const secondRun = compareRolloutTranscript(transcript, [
      { ...saved, messages: plan.messages, updatedAt: plan.lastAt },
    ])
    expect(secondRun).toEqual({
      kind: 'up-to-date',
      threadId: 'thread-100',
      conversationId: 'conv-1',
    })
  })

  it('completes the last assistant reply in-place keeping its original id only when recovered content is more complete', () => {
    const transcript = sampleTranscript([
      {
        turnId: 'turn-1',
        startedAt: 1_000,
        user: { text: '分析原因' },
        content: [{ type: 'text', text: '完整分析：原因是快照超过 32 MiB。' }],
        completedAt: 1_800,
        completed: true,
      },
    ])

    const truncatedConversation: SavedConversationInput = {
      id: 'conv-truncated',
      title: '分析原因',
      sessionId: 'thread-100',
      messages: [
        {
          id: 'u-orig',
          role: 'user',
          content: [{ type: 'text', text: '分析原因' }],
          timestamp: 1_000,
        },
        {
          id: 'a-orig-id',
          role: 'assistant',
          content: [{ type: 'text', text: '完整分析：' }],
          rawText: '完整分析：',
          timestamp: 1_200,
          isStreaming: true,
        },
      ],
    }

    const plan = compareRolloutTranscript(transcript, [truncatedConversation])
    expect(plan.kind).toBe('append')
    // One very long title must not make the whole scan result invalid.
    const longTitle = compareRolloutTranscript(transcript, [
      { ...truncatedConversation, title: '长'.repeat(300) },
    ])
    expect(longTitle).toMatchObject({ kind: 'append', title: '长'.repeat(200) })
    if (plan.kind !== 'append') throw new Error('expected append')
    expect(plan.missingTurns).toBe(1)
    expect(plan.messages).toHaveLength(2)
    expect(plan.messages[1]).toMatchObject({
      id: 'a-orig-id',
      role: 'assistant',
      content: [{ type: 'text', text: '完整分析：原因是快照超过 32 MiB。' }],
      isStreaming: false,
    })
    expect('rawText' in plan.messages[1]!).toBe(false)

    // When existing reply is already longer/more complete than rollout, never overwrite or shorten.
    const fullerConversation: SavedConversationInput = {
      ...truncatedConversation,
      messages: [
        truncatedConversation.messages![0]!,
        {
          id: 'a-orig-id',
          role: 'assistant',
          content: [{ type: 'text', text: '完整分析：原因是快照超过 32 MiB，且还有本地补充。' }],
          timestamp: 1_200,
        },
      ],
    }
    expect(compareRolloutTranscript(transcript, [fullerConversation]).kind).toBe('up-to-date')
  })

  it('anchors to the last occurrence when the same user text appears multiple times, and still appends a later identical prompt', () => {
    const transcript = sampleTranscript([
      {
        turnId: 'turn-1',
        startedAt: 1_000,
        user: { text: '继续' },
        content: [{ type: 'text', text: '第一次继续结果' }],
        completedAt: 1_100,
        completed: true,
      },
      {
        turnId: 'turn-2',
        startedAt: 2_000,
        user: { text: '继续' },
        content: [{ type: 'text', text: '第二次继续结果' }],
        completedAt: 2_100,
        completed: true,
      },
      {
        turnId: 'turn-3',
        startedAt: 3_000,
        user: { text: '收尾' },
        content: [{ type: 'text', text: '已收尾' }],
        completedAt: 3_100,
        completed: true,
      },
    ])

    const saved: SavedConversationInput = {
      id: 'conv-repeat',
      title: '重复文字测试',
      sessionId: 'thread-100',
      messages: [
        { id: 'u1', role: 'user', content: [{ type: 'text', text: '继续' }], timestamp: 1_000 },
        {
          id: 'a1',
          role: 'assistant',
          content: [{ type: 'text', text: '第一次继续结果' }],
          timestamp: 1_100,
        },
        { id: 'u2', role: 'user', content: [{ type: 'text', text: '继续' }], timestamp: 2_000 },
        {
          id: 'a2',
          role: 'assistant',
          content: [{ type: 'text', text: '第二次继续结果' }],
          timestamp: 2_100,
        },
      ],
    }

    const plan = compareRolloutTranscript(transcript, [saved])
    expect(plan.kind).toBe('append')
    if (plan.kind !== 'append') throw new Error('expected append')
    expect(plan.missingTurns).toBe(1)
    expect(plan.messages.slice(4).map((m) => m.id)).toEqual([
      'codex-turn-3-user',
      'codex-turn-3-assistant',
    ])

    // If a 4th turn also has user text "继续" after turn-3 was recovered, exact id keeps turn-4 recoverable.
    const transcriptWithFourth: RolloutTranscript = sampleTranscript([
      ...transcript.turns,
      {
        turnId: 'turn-4',
        startedAt: 4_000,
        user: { text: '继续' },
        content: [{ type: 'text', text: '第四次结果' }],
        completedAt: 4_100,
        completed: true,
      },
    ])
    const savedWithRecoveredSecond = {
      ...saved,
      messages: [
        saved.messages![0]!,
        saved.messages![1]!,
        {
          id: 'codex-turn-2-user',
          role: 'user' as const,
          content: [{ type: 'text' as const, text: '继续' }],
          timestamp: 2_000,
        },
        {
          id: 'codex-turn-2-assistant',
          role: 'assistant' as const,
          content: [{ type: 'text' as const, text: '第二次继续结果' }],
          timestamp: 2_100,
        },
      ],
    }
    const afterExactId = compareRolloutTranscript(transcriptWithFourth, [savedWithRecoveredSecond])
    expect(afterExactId.kind).toBe('append')
    if (afterExactId.kind !== 'append') throw new Error('expected append')
    expect(afterExactId.missingTurns).toBe(2)
  })

  it('produces a (找回) copy when sessionId matches but no anchor turn exists, and creates a new Codex conversation when unmatched', () => {
    const transcript = sampleTranscript([
      {
        turnId: 'turn-a',
        startedAt: 10_000,
        user: { text: '完全不同的历史记录' },
        content: [{ type: 'text', text: 'Codex 回复' }],
        completedAt: 10_500,
        completed: true,
      },
    ])

    const unmatchedAnchor: SavedConversationInput = {
      id: 'conv-origin',
      title: '支付模块重构',
      sessionId: 'thread-100',
      messages: [
        {
          id: 'u-other',
          role: 'user',
          content: [{ type: 'text', text: '本地最后一条对不上的消息' }],
          timestamp: 9_000_000,
        },
      ],
    }

    const copyPlan = compareRolloutTranscript(transcript, [unmatchedAnchor])
    expect(copyPlan.kind).toBe('copy')
    if (copyPlan.kind !== 'copy') throw new Error('expected copy')
    expect(copyPlan.preselected).toBe(false)
    expect(copyPlan.conversationId).toBe('conv-origin')
    expect(copyPlan.conversation.title).toBe('支付模块重构（找回）')
    expect(copyPlan.conversation.runtimeBinding).toEqual({ kind: 'codex' })
    expect(copyPlan.conversation.sessionId).toBe('thread-100')
    expect(copyPlan.conversation.sessionCompatibilityFingerprint).toBeNull()

    // Once the copy is saved alongside the untouched original, a second run is up-to-date.
    const afterCopy = compareRolloutTranscript(transcript, [unmatchedAnchor, copyPlan.conversation])
    expect(afterCopy).toEqual({
      kind: 'up-to-date',
      threadId: 'thread-100',
      conversationId: copyPlan.conversation.id,
    })

    // No matching sessionId -> create
    const createPlan = compareRolloutTranscript(transcript, [])
    expect(createPlan.kind).toBe('create')
    if (createPlan.kind !== 'create') throw new Error('expected create')
    expect(createPlan.preselected).toBe(false)
    expect(createPlan.conversationId).toBeNull()
    expect(createPlan.conversation.runtimeBinding).toEqual({ kind: 'codex' })
    expect(createPlan.conversation.sessionCompatibilityFingerprint).toBeNull()
  })

  const turn = (id: string, at: number, user: string, reply: string) => ({
    turnId: id,
    startedAt: at,
    user: { text: user },
    content: [{ type: 'text' as const, text: reply }],
    completedAt: at + 500,
    completed: true,
  })

  it('anchors repeated short prompts on the closest turn in time', () => {
    const turns = [1, 2, 3, 4, 5].map((n) => turn(`t${n}`, n * 600_000, '继续', `第 ${n} 答`))
    const saved: SavedConversationInput = {
      id: 'c',
      sessionId: 'thread-100',
      messages: turns.slice(0, 2).flatMap((item, index) => [
        {
          id: `u${index}`,
          role: 'user' as const,
          content: [{ type: 'text' as const, text: '继续' }],
          timestamp: item.startedAt - 40,
        },
        {
          id: `a${index}`,
          role: 'assistant' as const,
          content: item.content,
          timestamp: item.completedAt,
        },
      ]),
    }
    const plan = compareRolloutTranscript(sampleTranscript(turns), [saved])
    expect(plan).toMatchObject({ kind: 'append', missingTurns: 3 })
  })

  it('recognises a recovered conversation that has moved on to a new Codex session', () => {
    const transcript = sampleTranscript([turn('t1', 1_000, '问', '答')])
    const created = compareRolloutTranscript(transcript, [])
    if (created.kind !== 'create') throw new Error('expected create')
    const continued: SavedConversationInput = {
      ...created.conversation,
      sessionId: 'another-thread',
      messages: [
        ...created.conversation.messages,
        { id: 'new', role: 'user', content: [{ type: 'text', text: '接着聊' }], timestamp: 9e9 },
      ],
    }
    expect(compareRolloutTranscript(transcript, [continued]).kind).toBe('up-to-date')
  })

  it('does not duplicate a turn that was saved as several replies', () => {
    const transcript = sampleTranscript([
      {
        ...turn('t1', 1_000, '问', ''),
        content: [
          { type: 'text', text: '先看代码' },
          { type: 'text', text: '改好了' },
        ],
      },
    ])
    const reply = (id: string, text: string) => ({
      id,
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text }],
      timestamp: 1_200,
    })
    const saved: SavedConversationInput = {
      id: 'c',
      sessionId: 'thread-100',
      messages: [
        { id: 'u', role: 'user', content: [{ type: 'text', text: '问' }], timestamp: 1_000 },
        reply('a1', '先看代码'),
        reply('a2', '改好了'),
      ],
    }
    expect(compareRolloutTranscript(transcript, [saved]).kind).toBe('up-to-date')
  })
})

describe('CodexRecoveryService', () => {
  it('matches cwd via realpath, isolates single-file read errors, rejects busy conversations, and becomes empty on re-scan', async () => {
    const symlinkWorkspace = join(tempRoot, 'workspace-link')
    symlinkSync(workspaceDir, symlinkWorkspace)
    const otherWorkspace = join(tempRoot, 'other-workspace')
    mkdirSync(otherWorkspace, { recursive: true })

    // Rollout 1: recorded under real workspaceDir, scanned via symlinkWorkspace -> append
    writeRolloutFile('rollout-2026-12-13T10-00-00-thread-append.jsonl', [
      sessionMetaLine('thread-append', workspaceDir),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'ta-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:01.100Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: '第一轮' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.000Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: '第一轮回复' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:00:02.100Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 'ta-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:05:00.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'ta-2' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:05:00.100Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: '丢失的第二轮' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:05:02.000Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: '找回的第二轮回复' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:05:02.500Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 'ta-2' },
      }),
    ])

    // Rollout 2: busy conversation
    writeRolloutFile('rollout-2026-12-13T10-06-00-thread-busy.jsonl', [
      sessionMetaLine('thread-busy', symlinkWorkspace),
      JSON.stringify({
        timestamp: '2026-12-13T10:06:01.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'tb-1' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:06:01.100Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: '运行中首轮' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:06:02.000Z',
        type: 'event_msg',
        payload: { type: 'agent_message', message: '运行中首轮更完整的回复' },
      }),
      JSON.stringify({
        timestamp: '2026-12-13T10:06:03.000Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 'tb-1' },
      }),
    ])

    const tree = join(tempRoot, '.cclink-worktrees', 'hash', 'session-worktree-x')
    mkdirSync(tree, { recursive: true })
    writeRolloutFile('rollout-2026-12-13T10-07-00-thread-tree.jsonl', [
      sessionMetaLine('thread-tree', tree),
      JSON.stringify({
        timestamp: '2026-12-13T10:07:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: '独立目录' },
      }),
    ])
    // Rollout 3: another workspace -> ignored
    writeRolloutFile('rollout-2026-12-13T10-07-00-thread-other.jsonl', [
      sessionMetaLine('thread-other', otherWorkspace),
      JSON.stringify({
        timestamp: '2026-12-13T10:07:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: '其他项目' },
      }),
    ])

    // Broken rollout entry: directory or unreadable stream simulated via oversized/broken file?
    // Here we simulate a single-file read failure by placing a FIFO/unreadable or oversized line?
    // Even simpler: chmod 0o000 on one rollout file (when non-root) so createReadStream errors.
    const unreadable = writeRolloutFile('rollout-2026-12-13T10-08-00-thread-err.jsonl', [
      sessionMetaLine('thread-err', workspaceDir),
    ])
    chmodSync(unreadable, 0o000)

    let stored: SavedConversationInput[] = [
      {
        id: 'conv-append',
        title: '存储重构讨论',
        sessionId: 'thread-append',
        messages: [
          {
            id: 'u-1',
            role: 'user',
            content: [{ type: 'text', text: '第一轮' }],
            timestamp: Date.parse('2026-12-13T10:00:01.100Z'),
          },
          {
            id: 'a-1',
            role: 'assistant',
            content: [{ type: 'text', text: '第一轮回复' }],
            timestamp: Date.parse('2026-12-13T10:00:02.000Z'),
          },
        ],
      },
      {
        id: 'conv-busy',
        title: '正在运行的会话',
        sessionId: 'thread-busy',
        messages: [
          {
            id: 'ub-1',
            role: 'user',
            content: [{ type: 'text', text: '运行中首轮' }],
            timestamp: Date.parse('2026-12-13T10:06:01.100Z'),
          },
          {
            id: 'ab-1',
            role: 'assistant',
            content: [{ type: 'text', text: '运行中' }],
            timestamp: Date.parse('2026-12-13T10:06:01.500Z'),
          },
        ],
      },
    ]

    const busyIds = new Set(['conv-busy'])
    const service = new CodexRecoveryService({
      codexHome,
      claudeConfigDir: join(tempRoot, 'claude'),
      readConversations: async () => stored,
      writeConversations: async (_path, next) => {
        for (const item of next) {
          stored = [...stored.filter((saved) => saved.id !== item.id), item]
        }
      },
      isConversationBusy: (id) => busyIds.has(id),
    })

    try {
      const scanResult = await service.scan(symlinkWorkspace)
      expect(scanResult.items.some((item) => item.threadId === 'thread-tree')).toBe(false)
      expect(scanResult.failedFiles).toBe(1)
      expect(scanResult.items).toHaveLength(2)
      expect(JSON.stringify(scanResult)).not.toContain(workspaceDir)
      expect(JSON.stringify(scanResult)).not.toContain(codexHome)
      expect(JSON.stringify(scanResult)).not.toContain('找回的第二轮回复')

      const busyItem = scanResult.items.find((item) => item.threadId === 'thread-busy')
      const appendItem = scanResult.items.find((item) => item.threadId === 'thread-append')
      expect(busyItem).toMatchObject({
        conversationId: 'conv-busy',
        kind: 'append',
        preselected: false,
        busy: true,
      })
      expect(appendItem).toMatchObject({
        conversationId: 'conv-append',
        kind: 'append',
        missingTurns: 1,
        preselected: true,
      })

      const applyResults = await service.apply(symlinkWorkspace, [
        'thread-busy',
        'thread-append',
        'thread-err',
      ])
      expect(applyResults).toEqual([
        {
          threadId: 'thread-busy',
          ok: false,
          status: 'busy',
          kind: 'append',
          conversationId: 'conv-busy',
          message: '会话正在运行，请先等它结束',
        },
        {
          threadId: 'thread-append',
          ok: true,
          status: 'recovered',
          kind: 'append',
          conversationId: 'conv-append',
          recoveredTurns: 1,
          message: '已导入 1 轮对话',
        },
        {
          threadId: 'thread-err',
          ok: false,
          status: 'failed',
          message: '读取会话记录失败',
        },
      ])

      const updatedAppend = stored.find((item) => item.id === 'conv-append')
      expect(updatedAppend?.messages).toHaveLength(4)
      expect(updatedAppend?.messages?.[2]?.id).toBe('codex-ta-2-user')
      expect(updatedAppend?.messages?.[3]?.id).toBe('codex-ta-2-assistant')

      // Once busy finishes and is applied, a subsequent scan has 0 recoverable items.
      busyIds.clear()
      const finishBusy = await service.apply(symlinkWorkspace, ['thread-busy'])
      expect(finishBusy[0]?.status).toBe('recovered')

      const rescan = await service.scan(symlinkWorkspace)
      expect(rescan.items).toEqual([])
    } finally {
      chmodSync(unreadable, 0o600)
    }
  })
})
