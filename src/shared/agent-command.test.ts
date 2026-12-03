import { describe, expect, it } from 'vitest'
import {
  classifyClaudeNativeCommand,
  findStudioCommand,
  parseLeadingSlashCommand,
  toPassthroughClaudeCommands,
} from './agent-command'

describe('agent slash commands (ADR 0032)', () => {
  it('parses only a leading command, never paths or mid-text slashes', () => {
    expect(parseLeadingSlashCommand('/review src/main')).toEqual({
      name: 'review',
      args: 'src/main',
    })
    expect(parseLeadingSlashCommand('  /compact 保留结论 ')).toEqual({
      name: 'compact',
      args: '保留结论',
    })
    expect(parseLeadingSlashCommand('/claude:clear')).toEqual({ name: 'clear', args: '' })
    expect(parseLeadingSlashCommand('/Users/apple/x.md 看看')).toBeNull()
    expect(parseLeadingSlashCommand('看看 /review')).toBeNull()
    expect(parseLeadingSlashCommand('/')).toBeNull()
  })

  it('redirects state-changing commands to Studio instead of passing them through', () => {
    expect(classifyClaudeNativeCommand('clear')).toEqual({ kind: 'redirect', studioCommand: 'new' })
    expect(classifyClaudeNativeCommand('/Compact')).toEqual({
      kind: 'redirect',
      studioCommand: 'compact',
    })
    expect(classifyClaudeNativeCommand('model')).toEqual({
      kind: 'redirect',
      studioCommand: 'model',
    })
  })

  it('blocks permission, config, account, and unreviewed built-in commands', () => {
    for (const name of ['permissions', 'mcp', 'hooks', 'config', 'login', 'loop', 'agents']) {
      expect(classifyClaudeNativeCommand(name).kind).toBe('blocked')
    }
    expect(classifyClaudeNativeCommand('brand-new', new Set(['brand-new'])).kind).toBe('blocked')
  })

  it('passes reviewed commands and treats unknown names as plain text', () => {
    expect(classifyClaudeNativeCommand('review').kind).toBe('passthrough')
    expect(classifyClaudeNativeCommand('hello').kind).toBe('text')
  })

  it('keeps only reviewed commands from the SDK catalog', () => {
    const result = toPassthroughClaudeCommands([
      { name: 'review', description: 'Review a PR', argumentHint: '<pr>' },
      { name: 'clear', description: 'Clear', argumentHint: '' },
      { name: 'mcp', description: 'MCP', argumentHint: '' },
      { name: 'review', description: 'duplicate', argumentHint: '' },
    ])
    expect(result).toEqual([
      { name: 'review', description: 'Review a PR', argumentHint: '<pr>', source: 'claude-code' },
    ])
  })

  it('finds Studio commands by name', () => {
    expect(findStudioCommand('/New')?.id).toBe('new')
    expect(findStudioCommand('review')).toBeNull()
  })
})
